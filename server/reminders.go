package main

import (
	"context"
	"crypto/rand"
	"database/sql"
	"errors"
	"maps"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
)

var schedulerTick = 5 * time.Second

type reminderCreate struct {
	Post string              `json:"post_id"`
	At   int64               `json:"remind_at"`
	Note optionalProfileText `json:"note"`
}
type reminderPatch struct {
	At      *int64              `json:"remind_at"`
	Dismiss bool                `json:"dismiss"`
	Note    optionalProfileText `json:"note"`
}
type scheduledCreate struct {
	Message string              `json:"message"`
	At      int64               `json:"send_at"`
	Root    optionalProfileText `json:"root_id"`
}
type scheduledPatch struct {
	Message optionalProfileText `json:"message"`
	At      *int64              `json:"send_at"`
}

func extrasRoute(p []string) bool {
	return p[0] == "reminders" || p[0] == "scheduled-posts" || len(p) == 3 && p[0] == "channels" && p[2] == "scheduled-posts"
}
func extrasPayload(method string, p []string) any {
	switch {
	case method == "POST" && p[0] == "channels":
		return &scheduledCreate{}
	case method == "POST" && p[0] == "reminders" && len(p) == 1:
		return &reminderCreate{}
	case method == "PATCH" && len(p) == 2 && p[0] == "reminders":
		return &reminderPatch{}
	case method == "PATCH" && len(p) == 2 && p[0] == "scheduled-posts":
		return &scheduledPatch{}
	}
	return &struct{}{}
}

func extrasError(w http.ResponseWriter, err error) {
	var p problem
	switch {
	case errors.As(err, &p):
		reject(w, p.code, p.text)
	case errors.Is(err, sql.ErrNoRows):
		reject(w, 404, missing.text)
	default:
		reject(w, 500, "요청을 처리하지 못했습니다.")
	}
}
func (a *app) chatExtras(w http.ResponseWriter, r *http.Request, p []string, user account, key string, body any) {
	if len(p) > 1 && p[0] != "channels" {
		id, e := uuid.Parse(p[1])
		if e != nil || id.Version() != 4 || id.String() != p[1] {
			extrasError(w, missing)
			return
		}
	}
	if len(p) == 3 && p[0] == "scheduled-posts" && p[2] == "send-now" && r.Method == "POST" {
		post, err := a.deliverScheduledPost(r.Context(), p[1], user.Id, key)
		if err != nil {
			extrasError(w, err)
			return
		}
		reply(w, 200, post)
		return
	}
	tx, err := a.db.BeginTx(r.Context(), nil)
	if err != nil {
		extrasError(w, err)
		return
	}
	defer tx.Rollback()
	if !live(tx, key) {
		reject(w, 401, "세션이 만료되었습니다")
		return
	}
	op := operation{tx: tx, user: user, storage: a.storage}
	var out any
	var cid string
	now := time.Now().UnixMilli()
	if p[0] == "reminders" {
		out, err = op.reminderRequest(r.Method, p, body, now)
	} else {
		out, cid, err = op.scheduledRequest(r, p, body, now)
	}
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		extrasError(w, err)
		return
	}
	if cid != "" {
		a.scheduledChanged(user.Id, cid)
	}
	if r.Method == "POST" || r.Method == "PATCH" {
		a.wakeScheduler()
	}
	reply(w, 200, out)
}

func validFuture(at, now int64) bool {
	return at >= now+5000 && at <= now+(366*24*time.Hour).Milliseconds()
}
func validNote(note *string) bool {
	return note == nil || utf8.RuneCountInString(*note) <= 200 && strings.IndexFunc(*note, unicode.IsControl) < 0
}

const channelTitle = `case when c.type='D' then (select display_name from users where id=case when c.dm_user_a=m.user_id then c.dm_user_b else c.dm_user_a end) else lt_dec(c.name) end`
const reminderVisibility = ` join posts p on p.id=r.post_id and p.channel_id=r.channel_id
 left join posts root on root.id=p.root_id join users u on u.id=p.user_id
 join channels c on c.id=r.channel_id join channel_members m on m.channel_id=c.id and m.user_id=r.user_id
 where p.post_type='' and p.delete_at=0 and (c.type!='P' or coalesce(root.created_seq,p.created_seq)>=m.joined_seq)`

func (o *operation) reminders(id string) ([]M, error) {
	return o.rows(`select r.id,r.channel_id,`+channelTitle+` channel_name,c.type channel_type,r.post_id,p.root_id,u.display_name author_name,
 coalesce(nullif(substr(lt_dec(p.message),1,120),''),'(첨부파일)') snippet,r.remind_at,lt_dec(r.note) note,r.fired_at,r.created_at
 from message_reminders r`+reminderVisibility+` and r.user_id=? and r.dismissed_at=0 and (?='' or r.id=?) order by r.remind_at,r.id`, o.user.Id, id, id)
}

func (o *operation) reminderRequest(method string, p []string, body any, now int64) (any, error) {
	uid := o.user.Id
	if len(p) == 1 && method == "GET" {
		return o.reminders("")
	}
	if b, ok := body.(*reminderCreate); ok {
		if !validFuture(b.At, now) || !validNote(b.Note.value) || b.Post == "" {
			return nil, invalid
		}
		var cid string
		err := o.tx.QueryRow(`select p.channel_id from posts p left join posts root on root.id=p.root_id
 join channels c on c.id=p.channel_id join channel_members m on m.channel_id=c.id
 where p.id=? and m.user_id=? and p.post_type='' and p.delete_at=0 and (c.type!='P' or coalesce(root.created_seq,p.created_seq)>=m.joined_seq)`, b.Post, uid).Scan(&cid)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, forbidden
		}
		if err != nil {
			return nil, err
		}
		id := uuid.NewString()
		res, err := o.tx.Exec(`insert into message_reminders(id,user_id,channel_id,post_id,remind_at,note,created_at)
 select ?,?,?,?,?,lt_enc(coalesce(?,'')),? where (select count(*) from message_reminders where user_id=? and dismissed_at=0)<100`, id, uid, cid, b.Post, b.At, b.Note.value, now, uid)
		if err != nil {
			return nil, err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return nil, problem{409, "리마인더는 최대 100개까지 등록할 수 있습니다."}
		}
		items, err := o.reminders(id)
		if err != nil {
			return nil, err
		}
		if len(items) != 1 {
			return nil, forbidden
		}
		return items[0], nil
	}
	if len(p) != 2 {
		return nil, missing
	}
	var res sql.Result
	var err error
	switch method {
	case "DELETE":
		res, err = o.tx.Exec("delete from message_reminders where id=? and user_id=?", p[1], uid)
	case "PATCH":
		b := body.(*reminderPatch)
		if !b.Dismiss && b.At == nil && b.Note.value == nil || b.At != nil && !validFuture(*b.At, now) || !validNote(b.Note.value) {
			return nil, invalid
		}
		res, err = o.tx.Exec(`update message_reminders set dismissed_at=case when ? then ? else dismissed_at end,
 remind_at=coalesce(?,remind_at),fired_at=case when ? is null then fired_at else 0 end,note=coalesce(lt_enc(?),note)
 where id=? and user_id=? and dismissed_at=0`, b.Dismiss, now, b.At, b.At, b.Note.value, p[1], uid)
	default:
		return nil, missing
	}
	if err != nil {
		return nil, err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return nil, missing
	}
	return M{"ok": true}, nil
}

// Check membership and the thread's original creation sequence in the same
// transaction that reads or writes the post.
func (o *operation) memberChannel(cid string) (conversation, string, error) {
	ch := conversation{operation: o, id: cid}
	var name string
	err := o.tx.QueryRow(`select case when c.type='P' then m.joined_seq else 0 end,c.last_seq,`+channelTitle+`
 from channels c join channel_members m on m.channel_id=c.id join users u on u.id=m.user_id
 where c.id=? and m.user_id=? and u.is_active=1`, cid, o.user.Id).Scan(&ch.min, &ch.latest, &name)
	if errors.Is(err, sql.ErrNoRows) {
		err = forbidden
	}
	return ch, name, err
}
func (ch conversation) checkScheduledRoot(root string) error {
	if root == "" {
		return nil
	}
	var ok bool
	err := ch.tx.QueryRow(`select exists(select 1 from posts where id=? and channel_id=? and created_seq>=? and root_id is null and post_type='' and delete_at=0)`, root, ch.id, ch.min).Scan(&ok)
	if err != nil {
		return err
	}
	if !ok {
		return invalid
	}
	return nil
}

func validScheduledText(s string) bool { return strings.TrimSpace(s) != "" && len(s) <= 16384 }
func (o *operation) scheduledRequest(r *http.Request, p []string, body any, now int64) (any, string, error) {
	uid := o.user.Id
	if len(p) == 1 && r.Method == "GET" {
		cid := r.URL.Query().Get("channel_id")
		// Keep the author's own drafts and failure notices after removal, but
		// never disclose current channel metadata or an inaccessible thread.
		rows, err := o.rows(`select s.id,s.channel_id,coalesce(`+channelTitle+`,'') channel_name,coalesce(c.type,'') channel_type,
 case when c.id is not null and (c.type!='P' or root.created_seq>=m.joined_seq) then s.root_id end root_id,
 lt_dec(s.message) message,s.send_at,s.status,s.fail_reason,s.created_at,s.updated_at
 from scheduled_posts s left join channel_members m on m.channel_id=s.channel_id and m.user_id=s.user_id
 left join channels c on c.id=m.channel_id left join posts root on root.id=s.root_id
 where s.user_id=? and (?='' or s.channel_id=?) and (s.status='pending' or (s.status='failed' and s.updated_at>=?)) order by s.send_at,s.id`, uid, cid, cid, now-(7*24*time.Hour).Milliseconds())
		return rows, "", err
	}
	if b, ok := body.(*scheduledCreate); ok {
		cid := p[1]
		if !validScheduledText(b.Message) || !validFuture(b.At, now) {
			return nil, "", invalid
		}
		ch, _, err := o.memberChannel(cid)
		if err != nil {
			return nil, "", err
		}
		root := ""
		if b.Root.value != nil {
			root = *b.Root.value
		}
		if err = ch.checkScheduledRoot(root); err != nil {
			return nil, "", err
		}
		id := uuid.NewString()
		res, err := o.tx.Exec(`insert into scheduled_posts(id,user_id,channel_id,root_id,message,send_at,created_at,updated_at)
 select ?,?,?,nullif(?,''),lt_enc(?),?,?,? where (select count(*) from scheduled_posts where user_id=? and status='pending')<50`, id, uid, cid, root, b.Message, b.At, now, now, uid)
		if err != nil {
			return nil, "", err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return nil, "", problem{409, "예약 메시지는 최대 50개까지 등록할 수 있습니다."}
		}
		return M{"id": id, "channel_id": cid, "status": "pending", "send_at": b.At}, cid, nil
	}
	if len(p) != 2 || p[0] != "scheduled-posts" {
		return nil, "", missing
	}
	var cid string
	var err error
	switch r.Method {
	case "DELETE":
		err = o.tx.QueryRow("delete from scheduled_posts where id=? and user_id=? and status in ('pending','failed') returning channel_id", p[1], uid).Scan(&cid)
	case "PATCH":
		b := body.(*scheduledPatch)
		if b.At == nil && b.Message.value == nil || b.At != nil && !validFuture(*b.At, now) || b.Message.value != nil && !validScheduledText(*b.Message.value) {
			return nil, "", invalid
		}
		err = o.tx.QueryRow(`update scheduled_posts set message=coalesce(lt_enc(?),message),send_at=coalesce(?,send_at),updated_at=?
 where id=? and user_id=? and status='pending' returning channel_id`, b.Message.value, b.At, now, p[1], uid).Scan(&cid)
	default:
		return nil, "", missing
	}
	return M{"ok": true}, cid, err
}

func (a *app) ownerEvent(uid string, event M) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for p := range a.sockets {
		if p.uid == uid {
			select {
			case p.transient <- maps.Clone(event):
			default:
			}
		}
	}
}
func (a *app) scheduledChanged(uid, cid string) {
	a.ownerEvent(uid, M{"type": "scheduled_change", "channel_id": cid})
}

// A worker must recheck the due time after acquiring the transaction, since
// an edit, cancellation or send-now can race the scan.
func (a *app) deliverScheduledPost(ctx context.Context, id, uid, key string) (any, error) {
	tx, err := a.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	now := time.Now().UnixMilli()
	query := `select user_id,channel_id,coalesce(root_id,''),lt_dec(message) from scheduled_posts where id=? and status='pending'`
	args := []any{id}
	if uid == "" {
		query += " and send_at<=?"
		args = append(args, now)
	} else {
		if !live(tx, key) {
			return nil, problem{401, "세션이 만료되었습니다"}
		}
		query += " and user_id=?"
		args = append(args, uid)
	}
	var cid, root, message string
	if err = tx.QueryRow(query, args...).Scan(&uid, &cid, &root, &message); err != nil {
		return nil, err
	}
	op := operation{tx: tx, storage: a.storage, user: account{Id: uid}, input: input{Root: root, Message: message, RequestID: rand.Text()}}
	ch, _, err := op.memberChannel(cid)
	reason := ""
	if errors.Is(err, forbidden) {
		reason = "채널 접근 권한이 없어 전송하지 못했습니다."
	} else if err != nil {
		return nil, err
	} else if err = ch.checkScheduledRoot(root); errors.Is(err, invalid) {
		reason = "원본 메시지가 삭제되어 전송하지 못했습니다."
	} else if err != nil {
		return nil, err
	}
	var post any
	if reason != "" {
		_, err = tx.Exec("update scheduled_posts set status='failed',fail_reason=?,updated_at=? where id=?", reason, now, id)
	} else {
		// Use the live send path, including the event sequence, encryption, NFC
		// search text and membership-aware mention handling.
		post, err = ch.send()
		if err != nil {
			return nil, err
		}
		_, err = tx.Exec("update scheduled_posts set status='sent',sent_post_id=?,updated_at=? where id=?", post.(M)["id"], now, id)
	}
	if err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	if reason == "" {
		a.notifyChannel(cid)
	}
	a.scheduledChanged(uid, cid)
	if reason != "" {
		return nil, problem{409, reason}
	}
	return post, nil
}

func (a *app) wakeScheduler() {
	select {
	case a.schedulerWake <- struct{}{}:
	default:
	}
}
func (a *app) startScheduler() {
	a.peers.Add(1)
	go func() {
		defer a.peers.Done()
		ticker := time.NewTicker(schedulerTick)
		defer ticker.Stop()
		for {
			select {
			case <-a.shutdown:
				return
			case <-ticker.C:
			case <-a.schedulerWake:
			}
			a.schedulerPass()
		}
	}()
	a.wakeScheduler()
}

func (a *app) fireReminders(now int64) error {
	tx, err := a.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	op := operation{tx: tx}
	due, err := op.rows(`select r.id,r.user_id,r.channel_id,r.post_id from message_reminders r`+reminderVisibility+`
 and r.fired_at=0 and r.dismissed_at=0 and r.remind_at<=? and exists(select 1 from users owner where owner.id=r.user_id and owner.is_active=1)
 order by r.remind_at,r.id limit 256`, now)
	if err != nil {
		return err
	}
	for _, item := range due {
		if _, err = tx.Exec("update message_reminders set fired_at=? where id=?", now, item["id"]); err != nil {
			return err
		}
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	for _, item := range due {
		a.ownerEvent(item["user_id"].(string), M{"type": "reminder_due", "id": item["id"], "channel_id": item["channel_id"], "post_id": item["post_id"]})
	}
	if len(due) == 256 {
		a.wakeScheduler()
	}
	return nil
}

func (a *app) schedulerPass() {
	now := time.Now().UnixMilli()
	// Transient DB failures leave items pending for the next tick.
	_ = a.fireReminders(now)
	rows, err := a.db.Query("select id from scheduled_posts where status='pending' and send_at<=? order by send_at,id limit 256", now)
	if err != nil {
		return
	}
	var ids []string
	for rows.Next() {
		var id string
		if err = rows.Scan(&id); err != nil {
			break
		}
		ids = append(ids, id)
	}
	rows.Close()
	delivered := 0
	for _, id := range ids {
		select {
		case <-a.shutdown:
			return
		default:
		}
		if _, err = a.deliverScheduledPost(context.Background(), id, "", ""); err == nil {
			delivered++
		}
	}
	if len(ids) == 256 && delivered > 0 {
		a.wakeScheduler()
	}
}
