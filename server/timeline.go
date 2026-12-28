package main

import (
	"net/http"
	"slices"
	"strconv"
)

func (ch conversation) page(r *http.Request, joined int64) (any, error) {
	q := r.URL.Query()
	limit := 50
	if q.Has("limit") {
		limit, _ = strconv.Atoi(q.Get("limit"))
		if limit < 1 || limit > 100 {
			return nil, invalid
		}
	}
	var before, around, after int64
	count := 0
	for k, v := range map[string]*int64{"before_seq": &before, "around_seq": &around, "after_seq": &after} {
		if q.Has(k) {
			count++
			n, e := strconv.ParseInt(q.Get(k), 10, 64)
			if e != nil || n < 1 || count > 1 {
				return nil, invalid
			}
			*v = n
		}
	}
	prefix := "where p.channel_id=? and p.root_id is null and p.created_seq>=? "
	var rows []M
	var e error
	if around > 0 {
		var seq int64
		if ch.tx.QueryRow("select coalesce(root.created_seq,p.created_seq) from posts p "+joins+"where "+visible+" and p.created_seq=?", ch.id, ch.min, around).Scan(&seq) != nil {
			return nil, forbidden
		}
		rows, e = ch.queryPosts(prefix+"and p.created_seq<? order by p.created_seq desc limit ?", ch.id, ch.min, seq, limit/2)
		if e != nil {
			return nil, e
		}
		slices.Reverse(rows)
		right, err := ch.queryPosts(prefix+"and p.created_seq>=? order by p.created_seq limit ?", ch.id, ch.min, seq, limit-len(rows))
		if err != nil {
			return nil, err
		}
		rows = append(rows, right...)
	} else if after > 0 {
		rows, e = ch.queryPosts(prefix+"and p.created_seq>? order by p.created_seq limit ?", ch.id, ch.min, after, limit)
	} else {
		if before == 0 {
			before = ch.latest + 1
		}
		rows, e = ch.queryPosts(prefix+"and p.created_seq<? order by p.created_seq desc limit ?", ch.id, ch.min, before, limit)
		slices.Reverse(rows)
	}
	if e != nil {
		return nil, e
	}
	var oldest, newest int64
	var more, later bool
	if len(rows) > 0 {
		oldest = rows[0]["created_seq"].(int64)
		newest = rows[len(rows)-1]["created_seq"].(int64)
		e = ch.tx.QueryRow("select exists(select 1 from posts p "+prefix+"and p.created_seq<?),exists(select 1 from posts p "+prefix+"and p.created_seq>?)", ch.id, ch.min, oldest, ch.id, ch.min, newest).Scan(&more, &later)
	}
	return M{"posts": rows, "oldest_seq": oldest, "has_more": more, "has_newer": later, "joined_seq": joined, "latest_seq": ch.latest}, e
}
