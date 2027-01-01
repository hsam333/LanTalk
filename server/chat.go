package main

import (
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"golang.org/x/text/unicode/norm"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
)

// All authorization and writes for an operation share a single SQLite snapshot.
// Serialize the response and wake socket writers only after the commit.
type operation struct {
	tx                *sql.Tx
	storage           *storageCrypto
	user              account
	input             input
	key               string
	channel, personal string

	typing   string
	removed  map[string]bool
	eraseIDs []string
}
type problem struct {
	code int
	text string
}

func (p problem) Error() string { return p.text }

var forbidden = problem{403, "이 대화에 접근할 권한이 없습니다"}
var invalid = problem{400, "요청 내용을 확인하세요"}
var missing = problem{404, "대상을 찾을 수 없습니다"}

func (a *app) chat(w http.ResponseWriter, r *http.Request, path, key string, user account, i input) {
	tx, err := a.db.BeginTx(r.Context(), nil)
	if err != nil {
		reject(w, 503, "잠시 후 다시 시도하세요")
		return
	}
	op := operation{tx: tx, storage: a.storage, user: user, input: i, key: key}
	out, err := op.dispatch(r, path)
	if err == nil {
		err = tx.Commit()
	} else {
		tx.Rollback()
	}
	if err != nil {
		var p problem
		if errors.As(err, &p) {
			reject(w, p.code, p.text)
		} else if errors.Is(err, sql.ErrNoRows) {
			reject(w, 404, missing.text)
		} else {
			reject(w, 500, "대화 저장소 오류")
		}
		return
	}
	if op.removed != nil {
		a.signal(op.removed, true)
	}
	for _, id := range op.eraseIDs {
		_ = a.erase(id)
	}
	if op.typing != "" {
		a.typing(op.typing, user)
	}
	if op.channel != "" {
		a.notifyChannel(op.channel)
	}
	if op.personal != "" {
		a.notifyUser(op.personal)
	}
	reply(w, 200, out)
}
func (o *operation) rows(query string, args ...any) ([]M, error) {
	rows, e := o.tx.Query(query, args...)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	cols, e := rows.Columns()
	if e != nil {
		return nil, e
	}
	result := []M{}
	for rows.Next() {
		values := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for j := range cols {
			ptrs[j] = &values[j]
		}
		if e = rows.Scan(ptrs...); e != nil {
			return nil, e
		}
		row := M{}
		for j, name := range cols {
			row[name] = values[j]
		}
		result = append(result, row)
	}
	return result, rows.Err()
}

// Member lists retain the existing public profile shape (plus the non-sensitive
// preset); only the authenticated active-user directory exposes email/birthday.
const profileColumns = "u.id,u.username,u.display_name,u.is_active,u.avatar_version,u.avatar_preset,u.role"
const profiles = "select " + profileColumns + " from users u "
const directoryProfiles = "select " + profileColumns + ",lt_dec(u.email) as email,lt_dec(u.birthday) as birthday,lt_dec(u.user_group) as user_group from users u "

func (o *operation) dispatch(r *http.Request, path string) (any, error) {
	if !live(o.tx, o.key) {
		return nil, problem{401, "세션이 만료됐습니다"}
	}
	parts := strings.Split(path, "/")
	i := o.input
	switch r.Method + " " + path {
	case "POST mentions/read":
		return o.readMentions()
	case "GET users":
		q := r.URL.Query().Get("q")
		q = norm.NFC.String(q)
		return o.rows(directoryProfiles+"where u.is_active=1 and (instr(lower(u.username),lower(?)) or instr(lower(u.display_name),lower(?))) order by display_name", q, q)
	case "GET channels":
		return o.list()
	case "POST channels":
		if i.Type != "O" && i.Type != "P" {
			return nil, invalid
		}
		return o.create(false)
	case "POST channels/favorites/reorder":
		return o.reorderFavorites()
	case "POST channels/dm":
		return o.create(true)
	}
	if path == "search" && r.Method == "GET" {
		if r.URL.Query().Get("channel_id") == "" {
			q := norm.NFC.String(strings.TrimSpace(r.URL.Query().Get("q")))
			if q == "" {
				return nil, invalid
			}
			return o.searchPosts(q, "join channel_members m on m.channel_id=p.channel_id join channels c on c.id=m.channel_id where m.user_id=? and (c.type!='P' or coalesce(root.created_seq,p.created_seq)>=m.joined_seq) and p.post_type='' and p.delete_at=0", "p.created_at desc,p.id", o.user.Id)
		}
		parts = []string{"channels", r.URL.Query().Get("channel_id"), "search"}
	}
	if len(parts) < 2 {
		return nil, missing
	}
	cid := parts[1]
	if parts[0] == "posts" {
		if e := o.tx.QueryRow("select channel_id from posts where id=?", parts[1]).Scan(&cid); e != nil {
			return nil, forbidden
		}
	} else if parts[0] != "channels" {
		return nil, missing
	}
	var kind, creator string
	var latest, joined int64
	if e := o.tx.QueryRow("select c.type,c.creator_id,c.last_seq,coalesce(m.joined_seq,-1) from channels c left join channel_members m on m.channel_id=c.id and m.user_id=? where c.id=?", o.user.Id, cid).Scan(&kind, &creator, &latest, &joined); e != nil {
		return nil, forbidden
	}
	if parts[0] == "channels" && len(parts) == 3 && parts[2] == "join" && r.Method == "POST" {
		if kind == "D" {
			return nil, invalid
		}
		if kind != "O" {
			return nil, forbidden
		}
		return o.invite(cid, o.user.Id, latest)
	}
	if joined < 0 {
		return nil, forbidden
	}
	minSeq := int64(0)
	if kind == "P" {
		minSeq = joined
	}
	ch := conversation{o, cid, minSeq, latest}
	if parts[0] == "posts" {
		return ch.modify(r.Method, parts)
	}
	if len(parts) == 2 && (r.Method == "PATCH" || r.Method == "DELETE") {
		if kind == "D" {
			return nil, invalid
		}
		if creator != o.user.Id && o.user.Role != "admin" {
			return nil, forbidden
		}
		return ch.manage(r.Method)
	}
	if len(parts) < 3 {
		return nil, missing
	}
	if parts[2] == "members" {
		if len(parts) == 3 && r.Method == "GET" {
			return o.rows(profiles+"join channel_members m on m.user_id=u.id where m.channel_id=? order by u.display_name", cid)
		}
		if kind == "D" {
			return nil, invalid
		}
		if len(parts) == 3 && r.Method == "POST" {
			return o.invite(cid, i.UserID, latest)
		}
		if len(parts) == 4 && r.Method == "DELETE" {
			if parts[3] != o.user.Id && creator != o.user.Id && o.user.Role != "admin" {
				return nil, forbidden
			}
			res, e := o.tx.Exec("delete from channel_members where channel_id=? and user_id=?", cid, parts[3])
			if e != nil {
				return nil, e
			}
			if n, _ := res.RowsAffected(); n == 0 {
				return nil, missing
			}
			o.personal = parts[3]
			e = o.membership(cid, parts[3], "퇴장했습니다.")
			return M{"ok": true}, e
		}
		return nil, invalid
	}
	if len(parts) != 3 {
		return nil, missing
	}
	switch r.Method + " " + parts[2] {
	case "PATCH favorite":
		if i.Favorite == nil {
			return nil, invalid
		}
		var e error
		if *i.Favorite {
			_, e = o.tx.Exec(`update channel_members set is_favorite=1,favorite_order=(select coalesce(max(favorite_order),-1)+1 from channel_members where user_id=? and is_favorite=1) where channel_id=? and user_id=? and is_favorite=0`, o.user.Id, cid, o.user.Id)
		} else {
			_, e = o.tx.Exec("update channel_members set is_favorite=0,favorite_order=0 where channel_id=? and user_id=?", cid, o.user.Id)
		}
		o.personal = o.user.Id
		return M{"ok": true}, e
	case "PATCH pin":
		if i.Pinned == nil {
			return nil, invalid
		}
		_, e := o.tx.Exec("update channel_members set is_pinned=? where channel_id=? and user_id=?", *i.Pinned, cid, o.user.Id)
		o.personal = o.user.Id
		return M{"ok": true}, e
	case "PATCH mute":
		level := i.Level
		if i.Muted != nil {
			level = "all"
			if *i.Muted {
				level = "off"
			}
		}
		var isMuted int
		switch level {
		case "all", "direct":
		case "off":
			isMuted = 1
		default:
			return nil, invalid
		}
		_, e := o.tx.Exec("update channel_members set notify_level=?,is_muted=? where channel_id=? and user_id=?", level, isMuted, cid, o.user.Id)
		o.personal = o.user.Id
		return M{"ok": true, "notify_level": level, "is_muted": isMuted}, e
	case "GET search":
		q := norm.NFC.String(strings.TrimSpace(r.URL.Query().Get("q")))
		if q == "" {
			return nil, invalid
		}
		return ch.searchPosts(q, "where "+visible+" and p.post_type='' and p.delete_at=0", "p.created_seq desc", ch.id, ch.min)
	case "GET mentions":
		return ch.posts("p.delete_at=0 and exists(select 1 from post_mentions pm where pm.post_id=p.id and pm.mentioned_user_id=? and pm.is_read=0)", o.user.Id)
	case "GET pins":
		return ch.posts("p.delete_at=0 and p.is_pinned=1")
	case "POST typing":
		o.typing = cid
		return M{"ok": true}, nil
	case "POST posts":
		return ch.send()
	case "GET snapshot", "GET posts":
		if parts[2] == "snapshot" || r.URL.RawQuery != "" {
			return ch.page(r, joined)
		}
		rows, e := ch.posts("1")
		if e != nil {
			return nil, e
		}
		return M{"posts": rows, "latest_seq": latest, "joined_seq": joined}, nil
	case "GET events":
		since, e := strconv.ParseInt(r.URL.Query().Get("since_seq"), 10, 64)
		if e != nil || since < 0 {
			return nil, invalid
		}
		return ch.events(since)
	case "POST read":
		res, e := o.tx.Exec("update channel_members set last_read_root_seq=max(last_read_root_seq,?) where channel_id=? and user_id=? and exists(select 1 from posts where channel_id=? and root_id is null and delete_at=0 and created_seq=? and created_seq>=?)", i.Seq, cid, o.user.Id, cid, i.Seq, minSeq)
		if e != nil {
			return nil, e
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return nil, invalid
		}
		var seq int64
		e = o.tx.QueryRow("select last_read_root_seq from channel_members where channel_id=? and user_id=?", cid, o.user.Id).Scan(&seq)
		o.personal = o.user.Id
		return M{"last_read_root_seq": seq}, e
	}
	return nil, missing
}
func (o *operation) reorderFavorites() (any, error) {
	if o.input.OrderedIDs == nil {
		return nil, invalid
	}
	ids := *o.input.OrderedIDs
	var count int
	if e := o.tx.QueryRow("select count(*) from channel_members where user_id=? and is_favorite=1", o.user.Id).Scan(&count); e != nil {
		return nil, e
	}
	if len(ids) != count {
		return nil, invalid
	}
	seen := map[string]bool{}
	for order, id := range ids {
		if seen[id] {
			return nil, invalid
		}
		seen[id] = true
		r, e := o.tx.Exec("update channel_members set favorite_order=? where channel_id=? and user_id=? and is_favorite=1", order, id, o.user.Id)
		if e != nil {
			return nil, e
		}
		if n, e := r.RowsAffected(); e != nil {
			return nil, e
		} else if n != 1 {
			return nil, invalid
		}
	}
	o.personal = o.user.Id
	return M{"ok": true}, nil
}
func (o *operation) list() ([]M, error) {
	return o.rows(`select c.id,c.type,c.creator_id,lt_dec(c.description) as description,case when c.type='D' then other.display_name else lt_dec(c.name) end as name,
 c.last_post_at,coalesce(m.is_pinned,0) as is_pinned,coalesce(m.is_favorite,0) as is_favorite,coalesce(m.favorite_order,0) as favorite_order,coalesce(m.notify_level,'all') as notify_level,
 case when m.notify_level='off' then 1 else 0 end as is_muted,other.id as peer_id, m.joined_seq,coalesce(m.last_read_root_seq,0) as last_read_root_seq,
 case when m.user_id is null then 0 else c.last_seq end as latest_seq,
 (select count(*) from post_mentions pm join posts p on p.id=pm.post_id left join posts root on root.id=p.root_id where pm.mentioned_user_id=m.user_id and pm.channel_id=c.id and pm.is_read=0 and p.delete_at=0 and (c.type!='P' or coalesce(root.created_seq,p.created_seq)>=m.joined_seq)) as mentions,
 (select count(*) from posts p where p.channel_id=c.id and p.root_id is null and p.post_type='' and p.delete_at=0 and p.user_id!=? and p.created_seq>m.last_read_root_seq and (c.type!='P' or p.created_seq>=m.joined_seq)) as unread
 from channels c left join channel_members m on m.channel_id=c.id and m.user_id=?
 left join users other on other.id=case when c.dm_user_a=? then c.dm_user_b else c.dm_user_a end
 where c.type='O' or m.user_id is not null order by coalesce(m.is_pinned,0) desc,max(c.last_post_at,c.created_at) desc,c.id`, o.user.Id, o.user.Id, o.user.Id)
}
func (o *operation) create(dm bool) (any, error) {
	i := o.input
	name := strings.TrimSpace(i.Name)
	kind := i.Type
	var x, y any
	if dm {
		left, right := o.user.Id, i.UserID
		if left == right || !o.active(right) {
			return nil, invalid
		}
		if left > right {
			left, right = right, left
		}
		var existing string
		e := o.tx.QueryRow("select id from channels where dm_user_a=? and dm_user_b=?", left, right).Scan(&existing)
		if e == nil {
			return M{"id": existing}, nil
		}
		if !errors.Is(e, sql.ErrNoRows) {
			return nil, e
		}
		x, y, kind, name, i.Description = left, right, "D", "", ""
	} else if name == "" || len([]rune(name)) > 64 || len(i.Description) > 1024 {
		return nil, invalid
	}
	id := rand.Text()
	_, e := o.tx.Exec("insert into channels(id,type,name,description,dm_user_a,dm_user_b,creator_id,created_at,updated_at) values(?,?,lt_enc(?),lt_enc(?),?,?,?,unixepoch(),unixepoch())", id, kind, name, i.Description, x, y, o.user.Id)
	if e != nil {
		return nil, e
	}
	members := []string{o.user.Id}
	if dm {
		members = append(members, i.UserID)
	}
	for _, uid := range members {
		if _, e = o.tx.Exec("insert into channel_members(channel_id,user_id,joined_at,joined_seq) values(?,?,unixepoch(),1)", id, uid); e != nil {
			return nil, e
		}
	}
	_, e = o.event(id, "channel_created", "")
	return M{"id": id}, e
}
func (o *operation) active(uid string) bool {
	var n int
	return o.tx.QueryRow("select 1 from users where id=? and is_active=1", uid).Scan(&n) == nil
}
func (o *operation) invite(cid, uid string, latest int64) (any, error) {
	if !o.active(uid) {
		return nil, invalid
	}
	res, e := o.tx.Exec("insert into channel_members(channel_id,user_id,joined_at,joined_seq) values(?,?,unixepoch(),?) on conflict do nothing", cid, uid, latest+1)
	if e != nil {
		return nil, e
	}
	if n, _ := res.RowsAffected(); n > 0 {
		e = o.membership(cid, uid, "들어왔습니다.")
	}
	return M{"id": cid}, e
}
func (o *operation) event(cid, kind, pid string) (int64, error) {
	var seq int64
	e := o.tx.QueryRow("update channels set last_seq=last_seq+1,updated_at=unixepoch(),last_post_at=case when ?='posted' then unixepoch() else last_post_at end where id=? returning last_seq", kind, cid).Scan(&seq)
	if e != nil {
		return 0, e
	}
	_, e = o.tx.Exec("insert into channel_events values(?,?,?,nullif(?,''),'{}',unixepoch())", cid, seq, kind, pid)
	if e == nil && seq%100 == 0 {
		_, e = o.tx.Exec("delete from channel_events where channel_id=? and channel_event_seq<=?", cid, seq-2000)
	}
	o.channel = cid
	return seq, e
}

type conversation struct {
	*operation
	id          string
	min, latest int64
}

// Every read including replay uses the root creation position, never edit/reply time.
const visible = "p.channel_id=? and coalesce(root.created_seq,p.created_seq)>=?"
const fields = `p.id,p.channel_id,root.created_seq root_seq,(select count(*) from posts replies where replies.channel_id=p.channel_id and replies.root_id=p.id and replies.delete_at=0) reply_count,p.post_type,p.user_id,u.display_name,p.root_id,lt_dec(p.message) as message,lt_dec(p.webhook_name) as webhook_name,p.created_seq,p.created_at,p.edit_at,p.delete_at,p.is_pinned,p.pinned_at,
 (select json_group_array(json_object('id',id,'name',case when f.delete_at=0 then lt_dec(original_name_nfc) else '' end,
 'size',case when f.delete_at=0 then size_bytes else 0 end,
 'preview',json(case when f.delete_at=0 and preview_path!='' then 'true' else 'false' end),
 'deleted',json(case when f.delete_at>0 then 'true' else 'false' end))) from file_infos f where f.post_id=p.id and p.delete_at=0) files,
 (select json_group_array(json_object('emoji',emoji_name,'user',user_id)) from reactions where post_id=p.id and p.delete_at=0) reactions,
 exists(select 1 from post_mentions pm where pm.post_id=p.id and pm.mentioned_user_id=? and pm.is_read=0) mentioned`
const joins = " left join posts root on root.id=p.root_id join users u on u.id=p.user_id "

func (ch conversation) posts(where string, args ...any) ([]M, error) {
	return ch.queryPosts("where "+visible+" and ("+where+") order by p.created_seq", append([]any{ch.id, ch.min}, args...)...)
}

// Filter only the authorized rows, in their original order. Stop after
// 100 matches, then load full post/attachment JSON only for those IDs;
// the same transaction keeps the D-04 membership/epoch snapshot stable.
func (o *operation) searchPosts(q, visibleTail, order string, args ...any) ([]M, error) {
	rows, e := o.tx.Query("select p.id,p.search_text_nfc from posts p "+joins+visibleTail+" order by "+order, args...)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	q = strings.ToLower(norm.NFC.String(q))
	ids := []any{}
	for rows.Next() {
		var id, stored string
		if e = rows.Scan(&id, &stored); e != nil {
			return nil, e
		}
		plain, e := o.storage.decText(stored)
		if e != nil {
			return nil, e
		}
		if strings.Contains(strings.ToLower(norm.NFC.String(plain)), q) {
			ids = append(ids, id)
			if len(ids) == 100 {
				break
			}
		}
	}
	if e = rows.Err(); e != nil {
		return nil, e
	}
	if e = rows.Close(); e != nil {
		return nil, e
	}
	if len(ids) == 0 {
		return []M{}, nil
	}
	return o.queryPosts("where p.id in ("+strings.TrimSuffix(strings.Repeat("?,", len(ids)), ",")+") order by "+order, ids...)
}
func (o *operation) queryPosts(tail string, args ...any) ([]M, error) {
	rows, e := o.rows("select "+fields+" from posts p "+joins+tail, append([]any{o.user.Id}, args...)...)
	if e != nil {
		return nil, e
	}
	for _, r := range rows {
		for _, k := range []string{"files", "reactions"} {
			r[k] = json.RawMessage(r[k].(string))
		}
	}
	return rows, nil
}
func (ch conversation) one(id string) (M, error) {
	rows, e := ch.posts("p.id=?", id)
	if e != nil {
		return nil, e
	}
	if len(rows) == 0 {
		return nil, forbidden
	}
	return rows[0], nil
}
func (ch conversation) send() (any, error) {
	i := ch.input
	if len(i.Files) > 100 || (strings.TrimSpace(i.Message) == "" && len(i.Files) == 0) || len(i.Message) > 16384 || strings.HasPrefix(i.RequestID, "sys:") || i.RequestID == "" || len(i.RequestID) > 128 {
		return nil, invalid
	}
	slices.Sort(i.Files)
	b, _ := json.Marshal(append([]string{ch.id, i.Root, i.Message}, i.Files...))
	signature := digest(string(b))
	var prev, old string
	e := ch.tx.QueryRow("select id,request_hash from posts where user_id=? and client_request_id=?", ch.user.Id, i.RequestID).Scan(&prev, &old)
	if e == nil {
		if signature != old {
			return nil, problem{409, "이미 사용한 요청 번호입니다"}
		}
		return ch.one(prev)
	}
	if !errors.Is(e, sql.ErrNoRows) {
		return nil, e
	}
	if i.Root != "" {
		root, e := ch.one(i.Root)
		if e != nil {
			return nil, e
		}
		if root["post_type"] != "" || root["root_id"] != nil || root["delete_at"] != int64(0) {
			return nil, invalid
		}
	}
	id := rand.Text()
	seq, e := ch.event(ch.id, "posted", id)
	if e != nil {
		return nil, e
	}
	_, e = ch.tx.Exec("insert into posts(id,channel_id,created_seq,user_id,client_request_id,request_hash,root_id,message,search_text_nfc,created_at) values(?,?,?,?,?,?,nullif(?,''),lt_enc(?),lt_enc(?),?)", id, ch.id, seq, ch.user.Id, i.RequestID, signature, i.Root, i.Message, norm.NFC.String(i.Message), time.Now().UnixMilli())
	if e != nil {
		return nil, e
	}
	for _, fid := range i.Files {
		res, err := ch.tx.Exec("update file_infos set post_id=? where id=? and uploader_id=? and channel_id=? and post_id is null and schedule_id is null and memo_id is null and runbook_step_id is null and pending_scope not in ('memo','runbook') and delete_at=0", id, fid, ch.user.Id, ch.id)
		if err != nil {
			return nil, err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return nil, forbidden
		}
	}
	if e = ch.mentions(id, i.Message); e != nil {
		return nil, e
	}
	return ch.one(id)
}
func (ch conversation) modify(method string, parts []string) (any, error) {
	pid := parts[1]
	row, e := ch.one(pid)
	if e != nil {
		return nil, e
	}
	if row["post_type"] != "" {
		return nil, invalid
	}
	if len(parts) == 3 && parts[2] == "thread" && method == "GET" && row["root_id"] == nil {
		return ch.posts("p.id=? or p.root_id=?", pid, pid)
	}
	if len(parts) == 3 && (parts[2] == "pin" || parts[2] == "reactions") {
		return ch.decorate(pid, method, parts[2], row)
	}
	bot := row["webhook_name"] != ""
	adminDelete := bot && method == "DELETE" && ch.user.Role == "admin"
	if len(parts) != 2 || bot && method == "PATCH" || row["user_id"] != ch.user.Id && !adminDelete {
		return nil, forbidden
	}
	if row["delete_at"] != int64(0) {
		return nil, missing
	}
	var kind string
	switch method {
	case "PATCH":
		m := ch.input.Message
		if strings.TrimSpace(m) == "" || len(m) > 16384 {
			return nil, invalid
		}
		kind = "post_edited"
		_, e = ch.tx.Exec("update posts set message=lt_enc(?),search_text_nfc=lt_enc(?),edit_at=? where id=?", m, norm.NFC.String(m), time.Now().UnixMilli(), pid)
	case "DELETE":
		kind = "post_deleted"
		_, e = ch.tx.Exec("update posts set message='',search_text_nfc='',is_pinned=0,pinned_by=null,pinned_at=null,delete_at=? where id=?", time.Now().UnixMilli(), pid)
	default:
		return nil, invalid
	}
	if e != nil {
		return nil, e
	}
	if e = ch.mentions(pid, map[bool]string{true: ch.input.Message}[method == "PATCH"]); e != nil {
		return nil, e
	}
	if _, e = ch.event(ch.id, kind, pid); e != nil {
		return nil, e
	}
	return ch.one(pid)
}
func (ch conversation) events(since int64) (any, error) {
	var oldest int64
	e := ch.tx.QueryRow("select coalesce(min(channel_event_seq),?) from channel_events where channel_id=?", ch.latest+1, ch.id).Scan(&oldest)
	if e != nil {
		return nil, e
	}
	if since < oldest-1 || since > ch.latest {
		return nil, problem{410, "대화를 다시 동기화하세요"}
	}
	next := min(since+100, ch.latest)
	rows, e := ch.rows(`select e.channel_event_seq,e.event_type,e.post_id from channel_events e
 left join posts p on p.id=e.post_id left join posts root on root.id=p.root_id
 where e.channel_id=? and e.channel_event_seq>? and e.channel_event_seq<=? and
 ((e.post_id is null and e.channel_event_seq>=?) or (p.channel_id=e.channel_id and coalesce(root.created_seq,p.created_seq)>=?)) order by e.channel_event_seq`, ch.id, since, next, ch.min, ch.min)
	if e != nil {
		return nil, e
	}
	for _, event := range rows {
		if id, ok := event["post_id"].(string); ok {
			post, e := ch.one(id)
			if e != nil {
				return nil, e
			}
			event["post"] = post
			if rid, ok := post["root_id"].(string); ok {
				root, e := ch.one(rid)
				if e != nil {
					return nil, e
				}
				event["root"] = root
			}
		}
	}
	return M{"events": rows, "next_seq": next, "latest_seq": ch.latest}, nil
}
