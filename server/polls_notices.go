package main

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"golang.org/x/text/unicode/norm"
)

// Reject ambiguous privacy flags, null values and duplicate fields before
// decoding the endpoint-specific payload. A missing field may have a default.
type teamJSON struct{ target any }

func (b *teamJSON) UnmarshalJSON(raw []byte) error {
	dec := json.NewDecoder(bytes.NewReader(raw))
	if tok, err := dec.Token(); err != nil || tok != json.Delim('{') {
		return invalid
	}
	seen := map[string]bool{}
	for dec.More() {
		tok, err := dec.Token()
		if err != nil {
			return invalid
		}
		key := strings.ToLower(tok.(string))
		var value json.RawMessage
		if seen[key] || dec.Decode(&value) != nil || bytes.Equal(value, []byte("null")) {
			return invalid
		}
		seen[key] = true
	}
	dec = json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	return dec.Decode(b.target)
}

type pollCreate struct {
	Question  string   `json:"question"`
	Options   []string `json:"options"`
	Anonymous bool     `json:"is_anonymous"`
	Multiple  bool     `json:"allow_multiple"`
	Closes    int64    `json:"closes_at"`
}
type pollVote struct {
	Options []string `json:"option_ids"`
}
type noticeFields struct {
	Title  *string `json:"title"`
	Body   *string `json:"body"`
	Pinned *bool   `json:"is_pinned"`
}
type noticeCreate struct {
	noticeFields
	Scope   string `json:"scope"`
	Channel string `json:"channel_id"`
	Post    bool   `json:"post_to_channel"`
}

// Select a narrow payload before the shared strict JSON decoder runs.
func teamPayload(method string, p []string) any {
	switch p[0] {
	case "runbook-templates", "runbook-runs":
		return runbookPayload(method, p)
	case "meetings":
		return meetingPayload(method, p)
	case "diagrams":
		if method == "POST" && len(p) == 1 {
			return &diagramCreate{}
		}
		if method == "PATCH" && len(p) == 2 {
			return &diagramFields{}
		}
	case "whiteboards":
		if method == "POST" && len(p) == 1 {
			return &boardCreate{}
		}
		if method == "PATCH" && len(p) == 2 {
			return &boardFields{}
		}
	case "memos":
		if method == "POST" && len(p) == 1 {
			return &memoCreate{}
		}
		if method == "PATCH" && len(p) == 2 {
			return &memoPatch{}
		}
	case "bookmarks":
		if method == "POST" && len(p) == 1 {
			return &bookmarkInput{}
		}
	case "admin":
		if len(p) < 2 || p[1] != "webhooks" {
			return nil
		}
		if method == "POST" && len(p) == 2 {
			return &webhookCreate{}
		}
		if method == "PATCH" && len(p) == 3 {
			return &webhookPatch{}
		}
	case "channels":
		if len(p) != 3 || p[2] != "polls" {
			return nil
		}
		if method == "POST" {
			return &pollCreate{}
		}
	case "polls":
		if method == "POST" && len(p) == 3 && p[2] == "vote" {
			return &pollVote{}
		}
	case "notices":
		if method == "POST" && len(p) == 1 {
			return &noticeCreate{}
		}
		if method == "PATCH" && len(p) == 2 {
			return &noticeFields{}
		}
	case "tasks":
		if method == "POST" && len(p) == 1 {
			return &taskCreate{}
		}
		if method == "PATCH" && len(p) == 2 {
			return &taskPatch{}
		}
	default:
		return nil
	}
	return &struct{}{}
}

type teamOp struct {
	*operation
	now              int64
	kind, scope, cid string
	pollSeq          int64
	meetingID        string
	runbookID        string
	diagramID        string
	taskCreated      bool
}

func validTeamID(raw string) bool {
	id, err := uuid.Parse(raw)
	return err == nil && id.Version() == 4 && id.Variant() == uuid.RFC4122 && id.String() == raw
}

func (a *app) teamAPI(w http.ResponseWriter, r *http.Request, p []string, user account, key string, body any) {
	idIndex := 1
	if p[0] == "admin" {
		idIndex = 2
	}
	if p[0] != "channels" && len(p) > idIndex && !validTeamID(p[idIndex]) {
		extrasError(w, missing)
		return
	}
	tx, err := a.db.BeginTx(r.Context(), nil)
	if err != nil {
		extrasError(w, err)
		return
	}
	defer tx.Rollback()
	// Recheck role inside the write snapshot, including global administration.
	err = tx.QueryRow(`select u.role from users u join sessions s on s.user_id=u.id
 where u.id=? and s.token_hash=? and s.expires_at>unixepoch() and u.is_active=1 and u.must_change_password=0`, user.Id, key).Scan(&user.Role)
	if err != nil {
		reject(w, 401, "세션이 만료되었습니다")
		return
	}
	op := teamOp{operation: &operation{tx: tx, user: user, key: key, storage: a.storage}, now: time.Now().UnixMilli()}
	var result any
	switch p[0] {
	case "runbook-templates", "runbook-runs":
		result, err = op.runbookRequest(r, p, body)
	case "meetings":
		result, err = op.meetingRequest(r, p, body)
	case "diagrams":
		op.kind = "diagram_change"
		result, err = op.diagramRequest(r, p, body)
	case "whiteboards":
		op.kind = "whiteboard_change"
		result, err = op.boardRequest(r, p, body)
	case "memos", "bookmarks":
		op.kind, op.scope = "memo_change", "personal"
		result, err = op.vaultRequest(r, p, body)
	case "admin":
		result, err = op.webhookAdmin(r.Method, p[1:], body)
	case "channels", "polls":
		result, err = op.pollRequest(r.Method, p, body)
	case "notices":
		result, err = op.noticeRequest(r, p, body)
	case "tasks":
		result, err = op.taskRequest(r, p, body)
	}
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		extrasError(w, err)
		return
	}
	for _, id := range op.eraseIDs {
		_ = a.erase(id)
	}
	if op.channel != "" {
		a.notifyChannel(op.channel)
	}
	if p[0] == "runbook-runs" && len(p) == 3 && p[2] == "export" {
		a.exportRunbook(w, r, result.(M), user, key)
		return
	}
	if p[0] == "meetings" && len(p) == 3 && p[2] == "export" {
		a.exportMeeting(w, r, result.(M), user, key)
		return
	}
	if r.Method != "GET" && op.kind != "" {
		a.emitTeamChange(&op, op.kind)
		if op.taskCreated {
			a.emitTeamChange(&op, "task_change")
		}
	}
	reply(w, 200, result)
}

func (a *app) emitTeamChange(op *teamOp, kind string) {
	event := M{"type": kind, "channel_id": op.cid}
	if kind == "diagram_change" {
		event["id"] = op.diagramID
	}
	if kind == "runbook_change" {
		event["id"] = op.runbookID
	}
	if kind == "meeting_change" {
		event["id"] = op.meetingID
	}
	if kind == "poll_change" {
		event["_poll_seq"] = op.pollSeq
	} else {
		event["scope"] = op.scope
	}
	switch op.scope {
	case "global":
		a.broadcastEvent(event)
	case "personal":
		a.ownerEvent(op.user.Id, event)
	case "channel":
		a.channelEvent(op.cid, event)
	}
}

func teamTitle(raw string, max int) (string, bool) {
	s := norm.NFC.String(strings.TrimSpace(raw))
	return s, s != "" && utf8.RuneCountInString(s) <= max && strings.IndexFunc(raw, unicode.IsControl) < 0
}

func (o *teamOp) linkedPost(ch conversation, text string) (string, int64, error) {
	o.input = input{RequestID: rand.Text(), Message: text}
	post, err := ch.send()
	if err != nil {
		return "", 0, err
	}
	row := post.(M)
	return row["id"].(string), row["created_seq"].(int64), nil
}

func (o *teamOp) createPoll(ch conversation, b *pollCreate) (string, error) {
	question, ok := teamTitle(b.Question, 200)
	if !ok || len(b.Options) < 2 || len(b.Options) > 10 || b.Closes != 0 && (b.Closes < o.now+60000 || b.Closes > o.now+366*dayMS) {
		return "", invalid
	}
	seen := map[string]bool{}
	for i, raw := range b.Options {
		label, ok := teamTitle(raw, 100)
		if !ok || seen[label] {
			return "", invalid
		}
		seen[label] = true
		b.Options[i] = label
	}
	pid, seq, err := o.linkedPost(ch, "[투표] "+question)
	if err != nil {
		return "", err
	}
	o.pollSeq = seq
	id := uuid.NewString()
	_, err = o.tx.Exec(`insert into polls(id,channel_id,post_id,created_seq,creator_id,question,is_anonymous,allow_multiple,closes_at,created_at)
 values(?,?,?,?,?,lt_enc(?),?,?,?,?)`, id, ch.id, pid, seq, o.user.Id, question, b.Anonymous, b.Multiple, b.Closes, o.now)
	if err != nil {
		return "", err
	}
	for i, label := range b.Options {
		if _, err = o.tx.Exec("insert into poll_options(id,poll_id,sort_order,label) values(?,?,?,lt_enc(?))", uuid.NewString(), id, i, label); err != nil {
			return "", err
		}
	}
	return id, nil
}

// Only aggregate counts and the caller's own selections for anonymous polls.
// The voter projection is evaluated exclusively for public options.
func (o *teamOp) polls(ch conversation, id string) ([]M, error) {
	rows, err := o.rows(`select p.id,p.channel_id,p.post_id,p.creator_id,u.display_name creator_name,lt_dec(p.question) question,
 p.is_anonymous,p.allow_multiple,p.closes_at,p.closed_at,p.created_at,
 (select count(distinct user_id) from poll_votes where poll_id=p.id) total_voters,
 (select json_group_array(option_id order by option_id) from poll_votes where poll_id=p.id and user_id=?) my_votes
 from polls p join users u on u.id=p.creator_id where p.channel_id=? and p.created_seq>=? and (?='' or p.id=?)
 order by p.created_at desc,p.id desc`, o.user.Id, ch.id, ch.min, id, id)
	if err != nil || len(rows) == 0 {
		return rows, err
	}
	byID := make(map[string]M, len(rows))
	for _, row := range rows {
		row["is_anonymous"] = row["is_anonymous"] == int64(1)
		row["allow_multiple"] = row["allow_multiple"] == int64(1)
		at := row["closes_at"].(int64)
		row["is_closed"] = row["closed_at"].(int64) > 0 || at > 0 && at <= o.now
		row["my_votes"] = json.RawMessage(row["my_votes"].(string))
		row["options"] = []M{}
		byID[row["id"].(string)] = row
	}
	options, err := o.rows(`select x.poll_id,x.id,x.sort_order,lt_dec(x.label) label,
 (select count(*) from poll_votes v where v.poll_id=x.poll_id and v.option_id=x.id) count,
 case when p.is_anonymous=0 then (select json_group_array(json_object('id',u.id,'display_name',u.display_name) order by u.display_name,u.id)
 from poll_votes v join users u on u.id=v.user_id where v.poll_id=x.poll_id and v.option_id=x.id) end voters
 from polls p join poll_options x on x.poll_id=p.id where p.channel_id=? and p.created_seq>=? and (?='' or p.id=?)
 order by x.poll_id,x.sort_order,x.id`, ch.id, ch.min, id, id)
	if err != nil {
		return nil, err
	}
	for _, opt := range options {
		row := byID[opt["poll_id"].(string)]
		delete(opt, "poll_id")
		if v, ok := opt["voters"].(string); ok {
			opt["voters"] = json.RawMessage(v)
		} else {
			delete(opt, "voters")
		}
		row["options"] = append(row["options"].([]M), opt)
	}
	return rows, nil
}

func (o *teamOp) pollRequest(method string, p []string, body any) (any, error) {
	o.kind, o.scope = "poll_change", "channel"
	var id, creator string
	var multi, closed bool
	if p[0] == "channels" {
		o.cid = p[1]
	} else {
		if len(p) != 2 && len(p) != 3 {
			return nil, missing
		}
		id = p[1]
		err := o.tx.QueryRow(`select channel_id,created_seq,creator_id,allow_multiple,closed_at>0 or (closes_at>0 and closes_at<=?) from polls where id=?`, o.now, id).Scan(&o.cid, &o.pollSeq, &creator, &multi, &closed)
		if err != nil {
			return nil, err
		}
	}
	ch, _, err := o.memberChannel(o.cid)
	if err != nil {
		return nil, err
	}
	if id != "" && o.pollSeq < ch.min {
		return nil, forbidden
	}
	switch {
	case id == "" && method == "GET":
		return o.polls(ch, "")
	case id == "" && method == "POST":
		id, err = o.createPoll(ch, body.(*pollCreate))
	case len(p) == 3 && method == "POST" && p[2] == "vote":
		if closed {
			return nil, problem{409, "마감된 투표입니다."}
		}
		ids := body.(*pollVote).Options
		if ids == nil {
			return nil, invalid
		}
		unique := map[string]bool{}
		for _, opt := range ids {
			unique[opt] = true
		}
		if len(unique) > 10 || !multi && len(unique) > 1 {
			return nil, invalid
		}
		if _, err = o.tx.Exec("delete from poll_votes where poll_id=? and user_id=?", id, o.user.Id); err != nil {
			return nil, err
		}
		for opt := range unique {
			res, e := o.tx.Exec(`insert into poll_votes(poll_id,option_id,user_id,created_at)
 select poll_id,id,?,? from poll_options where poll_id=? and id=?`, o.user.Id, o.now, id, opt)
			if e != nil {
				return nil, e
			}
			if n, _ := res.RowsAffected(); n != 1 {
				return nil, invalid
			}
		}
	case len(p) == 3 && method == "POST" && p[2] == "close":
		if creator != o.user.Id && o.user.Role != "admin" {
			return nil, forbidden
		}
		_, err = o.tx.Exec("update polls set closed_at=? where id=? and closed_at=0", o.now, id)
	case len(p) == 2 && method == "DELETE":
		if creator != o.user.Id && o.user.Role != "admin" {
			return nil, forbidden
		}
		_, err = o.tx.Exec("delete from polls where id=?", id)
		return M{"ok": true}, err
	default:
		return nil, missing
	}
	if err != nil {
		return nil, err
	}
	rows, err := o.polls(ch, id)
	if err != nil {
		return nil, err
	}
	if len(rows) != 1 {
		return nil, missing
	}
	return rows[0], nil
}

func teamFilters(r *http.Request, personal string) (url.Values, error) {
	q, err := url.ParseQuery(r.URL.RawQuery)
	scope, cid := q.Get("scope"), q.Get("channel_id")
	if err != nil || len(q["scope"]) > 1 || len(q["channel_id"]) > 1 || scope != "" && scope != "channel" && scope != personal || scope == personal && cid != "" {
		return nil, invalid
	}
	return q, nil
}

func (o *teamOp) notices(id, scope, cid string) ([]M, error) {
	rows, err := o.rows(`select n.id,n.scope,n.channel_id,coalesce(lt_dec(c.name),'') channel_name,
 case when c.type!='P' or p.created_seq>=m.joined_seq then n.post_id end post_id,
 n.creator_id,u.display_name creator_name,lt_dec(n.title) title,lt_dec(n.body) body,n.is_pinned,n.created_at,n.updated_at,
 exists(select 1 from notice_acks a where a.notice_id=n.id and a.user_id=?1) acked_by_me,
 (select count(*) from notice_acks a join users v on v.id=a.user_id where a.notice_id=n.id and v.is_active=1
 and (n.scope='global' or exists(select 1 from channel_members cm where cm.channel_id=n.channel_id and cm.user_id=v.id))) ack_count,
 case when n.scope='global' then (select count(*) from users where is_active=1)
 else (select count(*) from channel_members cm join users v on cm.user_id=v.id where cm.channel_id=n.channel_id and v.is_active=1) end total_count
 from notices n join users u on u.id=n.creator_id left join channels c on c.id=n.channel_id
 left join posts p on p.id=n.post_id left join channel_members m on m.channel_id=n.channel_id and m.user_id=?1
 where (n.scope='global' or m.user_id is not null) and (?2='' or n.id=?2) and (?3='' or n.scope=?3) and (?4='' or n.channel_id=?4)
 order by n.is_pinned desc,n.created_at desc,n.id desc`, o.user.Id, id, scope, cid)
	for _, row := range rows {
		row["is_pinned"] = row["is_pinned"] == int64(1)
		row["acked_by_me"] = row["acked_by_me"] == int64(1)
	}
	return rows, err
}

func (o *teamOp) noticeDetail(id string) (any, error) {
	rows, err := o.notices(id, "", "")
	if err != nil {
		return nil, err
	}
	if len(rows) != 1 {
		return nil, missing
	}
	users, err := o.rows(`select u.id,u.display_name,lt_dec(u.user_group) user_group,a.acked_at
 from users u left join notice_acks a on a.user_id=u.id and a.notice_id=?
 where u.is_active=1 and (?='global' or exists(select 1 from channel_members m where m.user_id=u.id and m.channel_id=?))
 order by u.display_name,u.id`, id, o.scope, o.cid)
	if err != nil {
		return nil, err
	}
	acked, unread := []M{}, []M{}
	for _, u := range users {
		if u["acked_at"] == nil {
			delete(u, "acked_at")
			unread = append(unread, u)
		} else {
			acked = append(acked, u)
		}
	}
	rows[0]["acked_users"], rows[0]["unread_users"] = acked, unread
	return rows[0], nil
}

func (f *noticeFields) validate(create bool) error {
	if create && (f.Title == nil || f.Body == nil) || f.Title == nil && f.Body == nil && f.Pinned == nil {
		return invalid
	}
	if f.Title != nil {
		title, ok := teamTitle(*f.Title, 120)
		if !ok {
			return invalid
		}
		f.Title = &title
	}
	if f.Body != nil && (strings.TrimSpace(*f.Body) == "" || utf8.RuneCountInString(*f.Body) > 8000) {
		return invalid
	}
	return nil
}

func (o *teamOp) noticeRequest(r *http.Request, p []string, body any) (any, error) {
	o.kind = "notice_change"
	var id, creator string
	var err error
	if len(p) == 1 && r.Method == "GET" {
		q, e := teamFilters(r, "global")
		if e != nil {
			return nil, e
		}
		return o.notices("", q.Get("scope"), q.Get("channel_id"))
	}
	if b, ok := body.(*noticeCreate); ok {
		o.scope, o.cid = b.Scope, b.Channel
		if err = b.validate(true); err != nil {
			return nil, err
		}
		switch o.scope {
		case "global":
			if o.cid != "" {
				return nil, invalid
			}
			if o.user.Role != "admin" {
				return nil, forbidden
			}
		case "channel":
			if err = o.destination(o.scope, o.cid); err != nil {
				return nil, err
			}
		default:
			return nil, invalid
		}
		id = uuid.NewString()
		var post string
		if o.scope == "channel" && b.Post {
			ch, _, e := o.memberChannel(o.cid)
			if e != nil {
				return nil, e
			}
			post, _, err = o.linkedPost(ch, "[공지] "+*b.Title)
			if err != nil {
				return nil, err
			}
		}
		_, err = o.tx.Exec(`insert into notices(id,scope,channel_id,post_id,creator_id,title,body,is_pinned,created_at,updated_at)
 values(?,?,nullif(?,''),nullif(?,''),?,lt_enc(?),lt_enc(?),coalesce(?,0),?,?)`, id, o.scope, o.cid, post, o.user.Id, b.Title, b.Body, b.Pinned, o.now, o.now)
		if err != nil {
			return nil, err
		}
	} else {
		if len(p) != 2 && len(p) != 3 {
			return nil, missing
		}
		id = p[1]
		err = o.tx.QueryRow("select scope,coalesce(channel_id,''),creator_id from notices where id=?", id).Scan(&o.scope, &o.cid, &creator)
		if err != nil {
			return nil, err
		}
		if o.scope == "channel" {
			if err = o.destination(o.scope, o.cid); err != nil {
				return nil, err
			}
		}
		switch {
		case len(p) == 2 && r.Method == "GET":
			return o.noticeDetail(id)
		case len(p) == 3 && r.Method == "POST" && p[2] == "ack": // common acknowledgement below
		case len(p) == 2 && (r.Method == "PATCH" || r.Method == "DELETE"):
			if creator != o.user.Id && o.user.Role != "admin" {
				return nil, forbidden
			}
			if r.Method == "DELETE" {
				_, err = o.tx.Exec("delete from notices where id=?", id)
				return M{"ok": true}, err
			}
			b := body.(*noticeFields)
			if err = b.validate(false); err != nil {
				return nil, err
			}
			_, err = o.tx.Exec(`update notices set title=coalesce(lt_enc(?),title),body=coalesce(lt_enc(?),body),is_pinned=coalesce(?,is_pinned),updated_at=? where id=?`, b.Title, b.Body, b.Pinned, o.now, id)
			if err != nil {
				return nil, err
			}
			return o.noticeDetail(id)
		default:
			return nil, missing
		}
	}
	_, err = o.tx.Exec("insert or ignore into notice_acks(notice_id,user_id,acked_at) values(?,?,?)", id, o.user.Id, o.now)
	if err != nil {
		return nil, err
	}
	return o.noticeDetail(id)
}
