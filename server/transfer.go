package main

import (
	"fmt"
	"github.com/google/uuid"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

type idleStream struct {
	http.ResponseWriter
	body    io.ReadCloser
	timeout time.Duration
}

func idleIO(w http.ResponseWriter, b io.ReadCloser, d time.Duration) (http.ResponseWriter, io.ReadCloser) {
	s := &idleStream{w, b, d}
	return s, s
}
func (s *idleStream) Unwrap() http.ResponseWriter { return s.ResponseWriter }
func (s *idleStream) Close() error                { return s.body.Close() }
func (s *idleStream) Read(b []byte) (int, error) {
	ctl := http.NewResponseController(s.ResponseWriter)
	until := time.Now().Add(s.timeout)
	_ = ctl.SetReadDeadline(until)
	_ = ctl.SetWriteDeadline(until)
	return s.body.Read(b)
}
func (s *idleStream) Write(b []byte) (int, error) {
	_ = http.NewResponseController(s.ResponseWriter).SetWriteDeadline(time.Now().Add(s.timeout))
	return s.ResponseWriter.Write(b)
}
func (a *app) erase(id string) error {
	if uuid.Validate(id) != nil {
		return fmt.Errorf("invalid storage id")
	}
	for _, p := range []string{filepath.Join(a.dir, "files", id), filepath.Join(a.dir, "thumbs", id+".jpg")} {
		if err := os.Remove(p); err != nil && !os.IsNotExist(err) {
			a.cleanup.Store(id, true)
			return err
		}
	}
	return nil
}
func (a *app) discard(w http.ResponseWriter, id, uid string) {
	res, err := a.db.Exec("delete from file_infos where id=? and uploader_id=? and post_id is null and schedule_id is null and wiki_id is null and memo_id is null and runbook_step_id is null and is_preserved=0 and delete_at=0", id, uid)
	if err != nil {
		reject(w, 500, "첨부 삭제 실패")
		return
	}
	if n, _ := res.RowsAffected(); n != 1 {
		reject(w, 403, forbidden.text)
		return
	}
	if a.erase(id) != nil {
		reject(w, 500, "디스크 정리 지연")
		return
	}
	reply(w, 200, M{"ok": true})
}
func (a *app) sweep() error {
	a.cleanup.Range(func(k, v any) bool {
		if a.erase(k.(string)) == nil {
			a.cleanup.Delete(k)
		}
		return true
	})
	// Claim only expired, unlinked rows atomically. Never scan active uploads.
	rows, e := a.db.Query("delete from file_infos where post_id is null and schedule_id is null and wiki_id is null and memo_id is null and runbook_step_id is null and is_preserved=0 and delete_at=0 and created_at<? returning id", time.Now().Add(-24*time.Hour).UnixMilli())
	if e != nil {
		return e
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if e = rows.Scan(&id); e != nil {
			return e
		}
		ids = append(ids, id)
	}
	if e = rows.Err(); e != nil {
		return e
	}
	var err error
	for _, id := range ids {
		if e := a.erase(id); e != nil {
			err = e
		}
	}
	return err
}
