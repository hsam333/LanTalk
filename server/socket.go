package main

import (
	"crypto/rand"
	"github.com/gorilla/websocket"
	"maps"
	"sync/atomic"
	"time"
)

type peer struct {
	key, uid        string
	revoked, notify chan struct{}
	force           atomic.Bool
	schedule        chan struct{}
	wiki            chan struct{}
	transient       chan M
}

// Coalesce invalidations. No message bodies or membership data are queued.
func (a *app) notifyUser(uid string) { a.signal(map[string]bool{uid: true}, true) }
func (a *app) notifyChannel(cid string) {
	rows, err := a.db.Query("select user_id from channel_members where channel_id=?", cid)
	if err != nil {
		return
	}
	ids := map[string]bool{}
	for rows.Next() {
		var uid string
		if rows.Scan(&uid) == nil {
			ids[uid] = true
		}
	}
	rows.Close()
	a.signal(ids, false)
}
func (a *app) signal(users map[string]bool, force bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for p := range a.sockets {
		if users[p.uid] {
			if force {
				p.force.Store(true)
			}
			select {
			case p.notify <- struct{}{}:
			default:
			}
		}
	}
}

// Channel invalidations carry no content. A private poll also has the
// visibility boundary of its original chat post, even after poll deletion.
func (a *app) channelEvent(cid string, event M) {
	seq, _ := event["_poll_seq"].(int64)
	a.sendTeamEvent(event, `select m.user_id from channel_members m join users u on u.id=m.user_id
 join channels c on c.id=m.channel_id where c.id=? and u.is_active=1 and (c.type!='P' or ?=0 or m.joined_seq<=?)`, cid, seq, seq)
}
func (a *app) broadcastEvent(event M) {
	a.sendTeamEvent(event, "select id from users where is_active=1")
}
func (a *app) sendTeamEvent(event M, query string, args ...any) {
	rows, err := a.db.Query(query, args...)
	if err != nil {
		return
	}
	defer rows.Close()
	ids := map[string]bool{}
	for rows.Next() {
		var uid string
		if rows.Scan(&uid) != nil {
			return
		}
		ids[uid] = true
	}
	if rows.Err() != nil {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	for p := range a.sockets {
		if ids[p.uid] {
			select {
			case p.transient <- maps.Clone(event):
			default:
			}
		}
	}
}
func (a *app) canWriteTeamEvent(uid string, event M) bool {
	cid, _ := event["channel_id"].(string)
	if cid == "" {
		return true
	}
	seq, _ := event["_poll_seq"].(int64)
	delete(event, "_poll_seq")
	var ok int
	return a.db.QueryRow(`select 1 from channel_members m join channels c on c.id=m.channel_id
 join users u on u.id=m.user_id where m.user_id=? and u.is_active=1 and c.id=?
 and (c.type!='P' or ?=0 or m.joined_seq<=?)`, uid, cid, seq, seq).Scan(&ok) == nil
}

func (a *app) closeSockets(key string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for p := range a.sockets {
		if p.key == key {
			delete(a.sockets, p)
			close(p.revoked)
		}
	}
}
func (a *app) signalWiki() {
	a.mu.Lock()
	defer a.mu.Unlock()
	for p := range a.sockets {
		select {
		case p.wiki <- struct{}{}:
		default:
		}
	}
}

func (a *app) servePeer(c *websocket.Conn, key, uid string, exp int64) {
	p := &peer{key: key, uid: uid, revoked: make(chan struct{}), notify: make(chan struct{}, 1), schedule: make(chan struct{}, 1), wiki: make(chan struct{}, 1), transient: make(chan M, 32)}
	goingAway := func() {
		_ = c.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseGoingAway, ""), time.Now().Add(time.Second))
	}
	a.mu.Lock()
	select {
	case <-a.shutdown:
		a.mu.Unlock()
		goingAway()
		c.Close()
		return
	default:
	}
	a.peers.Add(1)
	a.sockets[p] = true
	a.mu.Unlock()
	c.SetReadLimit(1024)
	done := make(chan struct{})
	defer func() {
		c.Close()
		<-done
		a.mu.Lock()
		delete(a.sockets, p)
		a.mu.Unlock()
		a.presence(uid)
		a.peers.Done()
	}()
	c.SetReadDeadline(time.Now().Add(75 * time.Second))
	c.SetPongHandler(func(string) error { return c.SetReadDeadline(time.Now().Add(75 * time.Second)) })
	go func() {
		defer close(done)
		for {
			if _, _, err := c.ReadMessage(); err != nil {
				return
			}
		}
	}()
	write := func(v M) error { c.SetWriteDeadline(time.Now().Add(3 * time.Second)); return c.WriteJSON(v) }
	var valid int
	if a.db.QueryRow("select 1 from sessions where token_hash=? and expires_at>unixepoch()", key).Scan(&valid) != nil {
		write(M{"type": "session_revoked"})
		return
	}
	id := rand.Text()
	seq := 0
	var sent map[string]int64
	syncHeads := func(kind string) error {
		heads := map[string]int64{}
		rows, err := a.db.Query("select c.id,c.last_seq from channels c join channel_members m on m.channel_id=c.id where m.user_id=?", uid)
		if err != nil {
			return err
		}
		for rows.Next() {
			var channel string
			var pos int64
			if err = rows.Scan(&channel, &pos); err != nil {
				rows.Close()
				return err
			}
			heads[channel] = pos
		}
		if err = rows.Err(); err != nil {
			return err
		}
		select {
		case <-p.revoked:
			return write(M{"type": "session_revoked"})
		default:
		}
		force := p.force.Swap(false)
		if kind != "hello" && !force && maps.Equal(heads, sent) {
			return nil
		}
		sent = heads
		seq++
		frame := M{"type": kind, "seq": seq, "connection_id": id, "server_version": appVersion, "channels_latest_seq": heads}
		if kind == "hello" {
			frame["online"], frame["statuses"] = a.snapshotStatus()
		}
		return write(frame)
	}
	if syncHeads("hello") != nil {
		return
	}
	a.mu.Lock()
	a.broadcastStatus(uid, p)
	a.mu.Unlock()
	tick := time.NewTicker(30 * time.Second)
	defer tick.Stop()
	expiry := time.NewTimer(time.Until(time.Unix(exp, 0)))
	defer expiry.Stop()
	for {
		select {
		case <-done:
			return
		case <-a.shutdown:
			select {
			case <-p.revoked:
				write(M{"type": "session_revoked"})
			default:
				goingAway()
			}
			return
		case <-p.revoked:
			write(M{"type": "session_revoked"})
			return
		case <-expiry.C:
			write(M{"type": "session_revoked"})
			return
		case <-p.wiki:
			seq++
			if write(M{"type": "wiki_change", "seq": seq, "connection_id": id}) != nil {
				return
			}
		case <-p.schedule:
			seq++
			if write(M{"type": "schedule_change", "seq": seq, "connection_id": id}) != nil {
				return
			}
		case m := <-p.transient:
			switch m["type"] {
			case "diagram_change", "runbook_change", "meeting_change", "whiteboard_change", "poll_change", "notice_change", "task_change":
				if !a.canWriteTeamEvent(uid, m) {
					continue
				}
			}
			if m["type"] == "reminder_due" {
				// Membership may change while the frame waits in the queue.
				var ok int
				if a.db.QueryRow(`select 1 from message_reminders r`+reminderVisibility+` and r.id=? and r.user_id=? and r.fired_at>0 and r.dismissed_at=0`, m["id"], uid).Scan(&ok) != nil {
					continue
				}
			}
			if m["type"] == "typing" {
				var n int
				if a.db.QueryRow("select count(*) from channel_members where channel_id=? and user_id in (?,?)", m["channel_id"], uid, m["user_id"]).Scan(&n) != nil || n != 2 {
					continue
				}
			}
			select {
			case <-p.revoked:
				write(M{"type": "session_revoked"})
				return
			default:
			}
			seq++
			m["seq"] = seq
			m["connection_id"] = id
			if write(m) != nil {
				return
			}
		case <-p.notify:
			if syncHeads("sync") != nil {
				return
			}
		case <-tick.C:
			if syncHeads("sync") != nil {
				return
			}
			if c.WriteControl(websocket.PingMessage, nil, time.Now().Add(3*time.Second)) != nil {
				return
			}
		}
	}
}

func (a *app) online() map[string]bool { users, _ := a.snapshotStatus(); return users }
func (a *app) snapshotStatus() (map[string]bool, map[string]string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	users := map[string]bool{}
	states := map[string]string{}
	for p := range a.sockets {
		state := a.statuses[p.uid]
		if state == "" {
			state = "online"
		}
		states[p.uid] = state
		if state != "offline" {
			users[p.uid] = true
		}
	}
	return users, states
}
func (a *app) setStatus(uid, state string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.statuses == nil {
		a.statuses = map[string]string{}
	}
	a.statuses[uid] = state
	a.broadcastStatus(uid, nil)
}
func (a *app) presence(uid string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.broadcastStatus(uid, nil)
}

// Called with mu held. The new socket already has its own state in hello.
func (a *app) broadcastStatus(uid string, skip *peer) {
	state := "offline"
	for p := range a.sockets {
		if p.uid == uid {
			state = a.statuses[uid]
			if state == "" {
				state = "online"
			}
			break
		}
	}
	for p := range a.sockets {
		if p == skip {
			continue
		}
		select {
		case p.transient <- M{"type": "status_change", "user_id": uid, "active": state != "offline", "status": state}:
		default:
		}
	}
}
func (a *app) typing(cid string, who account) {
	key := [2]string{cid, who.Id}
	now := time.Now()
	a.mu.Lock()
	if a.typed == nil {
		a.typed = make(map[[2]string]time.Time)
	}
	if now.Sub(a.typed[key]) < 2*time.Second {
		a.mu.Unlock()
		return
	}
	if now.Sub(a.lastSweep) > 4*time.Second {
		for k, t := range a.typed {
			if now.Sub(t) >= 2*time.Second {
				delete(a.typed, k)
			}
		}
		a.lastSweep = now
	}
	a.typed[key] = now
	a.mu.Unlock()
	rows, e := a.db.Query("select user_id from channel_members where channel_id=?", cid)
	if e != nil {
		return
	}
	defer rows.Close()
	users := map[string]bool{}
	for rows.Next() {
		var uid string
		if rows.Scan(&uid) == nil {
			users[uid] = true
		}
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	for p := range a.sockets {
		if p.uid != who.Id && users[p.uid] {
			select {
			case p.transient <- M{"type": "typing", "user_id": who.Id, "channel_id": cid, "name": who.DisplayName}:
			default:
			}
		}
	}
}
