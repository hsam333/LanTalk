package main

import (
	"database/sql"
	"net/http"
	"regexp"
	"strings"
	"time"
)

var mention = regexp.MustCompile("(?i)(?:^|[^[:alnum:]_.@-])@([a-z0-9_.-]{1,48})")

func (ch conversation) mentions(pid, text string) error {
	existing, e := ch.rows("select mentioned_user_id,is_read,read_at from post_mentions where post_id=?", pid)
	if e != nil {
		return e
	}
	if _, e = ch.tx.Exec("delete from post_mentions where post_id=?", pid); e != nil {
		return e
	}
	for _, match := range mention.FindAllStringSubmatch(text, -1) {
		var uid string
		e = ch.tx.QueryRow(`select u.id from users u join channel_members m on m.user_id=u.id join channels c on c.id=m.channel_id
 join posts p on p.id=? left join posts root on root.id=p.root_id
 where m.channel_id=? and u.username=? and u.is_active=1 and u.id!=? and (c.type!='P' or coalesce(root.created_seq,p.created_seq)>=m.joined_seq)`, pid, ch.id, strings.TrimRight(match[1], "."), ch.user.Id).Scan(&uid)
		if e == sql.ErrNoRows {
			continue
		}
		if e != nil {
			return e
		}
		var read, at any = 0, 0
		for _, prev := range existing {
			if prev["mentioned_user_id"] == uid {
				read = prev["is_read"]
				at = prev["read_at"]
			}
		}
		if _, e = ch.tx.Exec("insert or ignore into post_mentions values(?,?,?,?,?)", ch.id, pid, uid, read, at); e != nil {
			return e
		}
	}
	return nil
}
func (o *operation) readMentions() (any, error) {
	i := o.input
	if len(i.PostIDs) > 100 || len(i.PostIDs) == 0 && i.Channel == "" {
		return nil, invalid
	}
	args := []any{time.Now().UnixMilli(), o.user.Id}
	sql := `update post_mentions set is_read=1,read_at=? where is_read=0 and mentioned_user_id=? and exists(
 select 1 from channel_members m join channels c on c.id=m.channel_id join posts p on p.id=post_mentions.post_id left join posts root on root.id=p.root_id
 where m.channel_id=post_mentions.channel_id and m.user_id=post_mentions.mentioned_user_id and p.delete_at=0 and (c.type!='P' or coalesce(root.created_seq,p.created_seq)>=m.joined_seq))`
	if i.Channel != "" {
		sql += " and channel_id=?"
		args = append(args, i.Channel)
	}
	if len(i.PostIDs) > 0 {
		sql += " and post_id in (" + strings.TrimRight(strings.Repeat("?,", len(i.PostIDs)), ",") + ")"
		for _, id := range i.PostIDs {
			args = append(args, id)
		}
	}
	res, e := o.tx.Exec(sql, args...)
	if e != nil {
		return nil, e
	}
	n, _ := res.RowsAffected()
	if n > 0 {
		o.personal = o.user.Id
	}
	return M{"updated": n}, nil
}
func (ch conversation) decorate(id, method, action string, row M) (any, error) {
	if row["delete_at"] != int64(0) {
		return nil, missing
	}
	if method != http.MethodPost && method != http.MethodDelete {
		return nil, invalid
	}
	add := method == http.MethodPost
	kind := "post_unpinned"
	query := "update posts set is_pinned=0,pinned_by=null,pinned_at=null where id=? and is_pinned=1"
	args := []any{id}
	if action == "reactions" {
		emoji := ch.input.Emoji
		if emoji == "" || len(emoji) > 48 || strings.TrimSpace(emoji) != emoji {
			return nil, invalid
		}
		args = []any{id, ch.user.Id, emoji}
		kind = "reaction_removed"
		query = "delete from reactions where post_id=? and user_id=? and emoji_name=?"
		if add {
			kind = "reaction_added"
			query = "insert or ignore into reactions values(?,?,?,?)"
			args = append(args, time.Now().UnixMilli())
		}
	} else if add {
		kind = "post_pinned"
		query = "update posts set is_pinned=1,pinned_by=?,pinned_at=? where id=? and is_pinned=0"
		args = []any{ch.user.Id, time.Now().UnixMilli(), id}
	}
	res, e := ch.tx.Exec(query, args...)
	if e != nil {
		return nil, e
	}
	if n, _ := res.RowsAffected(); n > 0 {
		if _, e = ch.event(ch.id, kind, id); e != nil {
			return nil, e
		}
	}
	return ch.one(id)
}
