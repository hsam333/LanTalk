package main

import (
	"crypto/rand"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"golang.org/x/text/unicode/norm"
)

type webhookCreate struct {
	Channel string `json:"channel_id"`
	Name    string `json:"name"`
}
type webhookPatch struct {
	Name   *string `json:"name"`
	Active *bool   `json:"is_active"`
}
type webhookMessage struct {
	Text     string  `json:"text"`
	Username *string `json:"username"`
}

func webhookToken() string {
	var buf [32]byte
	rand.Read(buf[:])
	return base64.RawURLEncoding.EncodeToString(buf[:])
}

func (o *teamOp) webhooks(id string) ([]M, error) {
	rows, err := o.rows(`select h.id,h.channel_id,lt_dec(c.name) channel_name,lt_dec(h.name) name,h.token_prefix,h.is_active,h.last_used_at,h.created_at,h.updated_at
 from inbound_webhooks h join channels c on c.id=h.channel_id where (?='' or h.id=?) order by h.created_at desc,h.id desc`, id, id)
	for _, row := range rows {
		row["is_active"] = row["is_active"] == int64(1)
	}
	return rows, err
}

func (o *teamOp) webhookAdmin(method string, p []string, body any) (any, error) {
	if o.user.Role != "admin" {
		return nil, problem{403, "관리자 전용입니다"}
	}
	var id, secret string
	if len(p) > 1 {
		id = p[1]
	}
	switch {
	case len(p) == 1 && method == "GET":
		return o.webhooks("")
	case len(p) == 1 && method == "POST":
		v := body.(*webhookCreate)
		name, ok := teamTitle(v.Name, 40)
		if !ok || v.Channel == "" {
			return nil, invalid
		}
		var allowed bool
		if err := o.tx.QueryRow("select exists(select 1 from channels where id=? and type!='D')", v.Channel).Scan(&allowed); err != nil {
			return nil, err
		}
		if !allowed {
			return nil, forbidden
		}
		id, secret = uuid.NewString(), webhookToken()
		res, err := o.tx.Exec(`insert into inbound_webhooks(id,channel_id,creator_id,name,token_hash,token_prefix,created_at,updated_at)
 select ?,?,?,lt_enc(?),?,?,?,? where (select count(*) from inbound_webhooks)<100`, id, v.Channel, o.user.Id, name, digest(secret), secret[:8], o.now, o.now)
		if err != nil {
			return nil, err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return nil, problem{409, "웹훅은 최대 100개까지 등록할 수 있습니다."}
		}
	case len(p) == 2 && method == "PATCH":
		v := body.(*webhookPatch)
		if v.Name == nil && v.Active == nil {
			return nil, invalid
		}
		if v.Name != nil {
			name, ok := teamTitle(*v.Name, 40)
			if !ok {
				return nil, invalid
			}
			v.Name = &name
		}
		if _, err := o.tx.Exec(`update inbound_webhooks set name=coalesce(lt_enc(?),name),is_active=coalesce(?,is_active),updated_at=? where id=?`, v.Name, v.Active, o.now, id); err != nil {
			return nil, err
		}
	case len(p) == 3 && method == "POST" && p[2] == "rotate":
		secret = webhookToken()
		if _, err := o.tx.Exec("update inbound_webhooks set token_hash=?,token_prefix=?,updated_at=? where id=?", digest(secret), secret[:8], o.now, id); err != nil {
			return nil, err
		}
	case len(p) == 2 && method == "DELETE":
		err := o.tx.QueryRow("delete from inbound_webhooks where id=? returning id", id).Scan(&id)
		return M{"ok": true}, err
	default:
		return nil, missing
	}
	rows, err := o.webhooks(id)
	if err != nil {
		return nil, err
	}
	if len(rows) != 1 {
		return nil, missing
	}
	item := rows[0]
	if secret != "" {
		item["token"] = secret
		item["url_path"] = "/api/v1/webhooks/" + id + "/" + secret
	}
	return item, nil
}

// Only authenticated requests enter the rolling window. Rotation preserves
// the window, and expired IDs are pruned even after channel deletion.
type webhookLimiter struct {
	mu   sync.Mutex
	hits map[string][]time.Time
}

func (l *webhookLimiter) allow(id string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	cutoff := now.Add(-time.Minute)
	if l.hits == nil {
		l.hits = make(map[string][]time.Time)
	}
	for key, times := range l.hits {
		if !times[len(times)-1].After(cutoff) {
			delete(l.hits, key)
		}
	}
	hits := l.hits[id]
	for len(hits) > 0 && !hits[0].After(cutoff) {
		hits = hits[1:]
	}
	if len(hits) >= 30 {
		return false
	}
	l.hits[id] = append(hits, now)
	return true
}

var badWebhook = problem{401, "유효하지 않은 웹훅입니다."}

func (a *app) incomingWebhook(w http.ResponseWriter, r *http.Request, id, secret string) {
	if !validTeamID(id) || len(secret) < 32 || len(secret) > 128 {
		extrasError(w, badWebhook)
		return
	}
	var stored string
	err := a.db.QueryRowContext(r.Context(), "select token_hash from inbound_webhooks where id=? and is_active=1", id).Scan(&stored)
	if err != nil || subtle.ConstantTimeCompare([]byte(stored), []byte(digest(secret))) != 1 {
		extrasError(w, badWebhook)
		return
	}
	if !a.webhookLimit.allow(id) {
		reject(w, 429, "요청이 너무 많습니다. 잠시 후 다시 시도하세요.")
		return
	}
	var msg webhookMessage
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 65536))
	if dec.Decode(&teamJSON{&msg}) != nil || dec.Decode(new(any)) != io.EOF {
		extrasError(w, invalid)
		return
	}
	msg.Text = strings.TrimSpace(msg.Text)
	if msg.Text == "" || utf8.RuneCountInString(msg.Text) > 8000 {
		extrasError(w, invalid)
		return
	}
	if msg.Username != nil {
		name, ok := teamTitle(*msg.Username, 40)
		if !ok {
			extrasError(w, invalid)
			return
		}
		msg.Username = &name
	}
	tx, err := a.db.BeginTx(r.Context(), nil)
	if err != nil {
		extrasError(w, err)
		return
	}
	defer tx.Rollback()
	op := operation{tx: tx}
	pid, err := op.deliverWebhook(id, stored, msg)
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		extrasError(w, err)
		return
	}
	a.notifyChannel(op.channel)
	reply(w, 200, M{"ok": true, "post_id": pid})
}

func (o *operation) deliverWebhook(id, verifiedHash string, msg webhookMessage) (string, error) {
	// Never hold SQLite's single connection while reading an unauthenticated
	// stream. Recheck for revocation or rotation in the posting transaction.
	var name, cid, hash string
	err := o.tx.QueryRow(`select h.channel_id,h.creator_id,lt_dec(h.name),h.token_hash from inbound_webhooks h
 join channels c on c.id=h.channel_id where h.id=? and h.is_active=1 and c.type!='D'`, id).Scan(&cid, &o.user.Id, &name, &hash)
	if errors.Is(err, sql.ErrNoRows) {
		return "", badWebhook
	}
	if err != nil {
		return "", err
	}
	if subtle.ConstantTimeCompare([]byte(hash), []byte(verifiedHash)) != 1 {
		return "", badWebhook
	}
	if msg.Username != nil {
		name = *msg.Username
	}
	pid := rand.Text()
	seq, err := o.event(cid, "posted", pid)
	if err != nil {
		return "", err
	}
	now := time.Now().UnixMilli()
	_, err = o.tx.Exec(`insert into posts(id,channel_id,created_seq,user_id,client_request_id,request_hash,webhook_name,message,search_text_nfc,created_at)
 values(?,?,?,?,?,?,lt_enc(?),lt_enc(?),lt_enc(?),?)`, pid, cid, seq, o.user.Id, "sys:webhook:"+pid, digest(msg.Text), name, msg.Text, norm.NFC.String(msg.Text), now)
	if err != nil {
		return "", err
	}
	ch := conversation{operation: o, id: cid}
	if err = ch.mentions(pid, msg.Text); err != nil {
		return "", err
	}
	_, err = o.tx.Exec("update inbound_webhooks set last_used_at=? where id=?", now, id)
	return pid, err
}
