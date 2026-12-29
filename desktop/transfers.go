package main

import (
	"context"
	"crypto/rand"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

type selectedFile struct {
	path   string
	client *http.Client
}
type selection struct{ Key, Name string }
type progress struct {
	ctx    context.Context
	cancel context.CancelFunc
	timer  *time.Timer
	done   atomic.Int64
	total  int64
}
type meter struct {
	io.Reader
	p *progress
}

func (m meter) Read(b []byte) (int, error) {
	n, e := m.Reader.Read(b)
	if n > 0 {
		m.p.done.Add(int64(n))
		m.p.timer.Reset(time.Minute)
	}
	return n, e
}
func (c *Client) start(t *transfer, id string, total int64) (func(), error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if t.client != c.http || id == "" || c.jobs[id] != nil {
		return nil, errors.New("전송 세션 오류")
	}
	if c.jobs == nil {
		c.jobs = map[string]*progress{}
	}
	ctx, cancel := context.WithCancel(context.Background())
	p := &progress{ctx: ctx, cancel: cancel, total: total, timer: time.AfterFunc(time.Minute, cancel)}
	c.jobs[id] = p
	t.job = p
	return func() { p.timer.Stop(); cancel(); c.mu.Lock(); delete(c.jobs, id); c.mu.Unlock() }, nil
}
func (c *Client) CancelTransfer(id string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if p := c.jobs[id]; p != nil {
		p.cancel()
	}
	delete(c.selected, id)
}
func (c *Client) Progress(id string) int {
	c.mu.Lock()
	defer c.mu.Unlock()
	if p := c.jobs[id]; p != nil && p.total > 0 {
		return min(99, int(p.done.Load()*100/p.total))
	}
	return 0
}
func (c *Client) selections(t transfer, paths []string) []selection {
	var regular []string
	hasFolder := false
	for _, path := range paths {
		if strings.TrimSpace(path) == "" {
			continue
		}
		info, err := os.Stat(path)
		if err != nil {
			continue
		}
		if info.IsDir() {
			hasFolder = true
		}
		if info.Mode().IsRegular() {
			regular = append(regular, path)
			if len(regular) > 100 {
				break
			}
		}
	}

	c.mu.Lock()
	defer c.mu.Unlock()
	if t.client != c.http {
		return nil
	}
	if len(regular) == 0 {
		if hasFolder {
			return []selection{{Name: "폴더는 첨부할 수 없습니다. 파일만 끌어 놓으세요."}}
		}
		return nil
	}
	if len(regular) > 100 {
		return []selection{{Name: "파일은 최대 100개입니다"}}
	}
	if c.selected == nil {
		c.selected = map[string]selectedFile{}
	}
	var out []selection
	for _, path := range regular {
		key := rand.Text()
		c.selected[key] = selectedFile{path, t.client}
		time.AfterFunc(8*time.Hour, func() { c.mu.Lock(); delete(c.selected, key); c.mu.Unlock() })
		out = append(out, selection{key, filepath.Base(path)})
	}
	return out
}
func (c *Client) PickFiles() ([]selection, error) {
	t, e := c.transfer()
	if e != nil {
		return nil, e
	}
	paths, e := runtime.OpenMultipleFilesDialog(c.ctx, runtime.OpenDialogOptions{Title: "공유할 파일 선택"})
	if e != nil {
		return nil, e
	}
	return c.selections(t, paths), nil
}
func (c *Client) drop(x, y int, paths []string) {
	t, e := c.transfer()
	if e != nil {
		return
	}
	if items := c.selections(t, paths); len(items) > 0 {
		runtime.EventsEmit(c.ctx, "lm:drop", x, y, items)
	}
}
func (c *Client) UploadFile(cid, key string) (string, error) {
	return c.uploadSelected("", cid, key)
}
func (c *Client) UploadScheduleFile(scope, cid, key string) (string, error) {
	if !(scope == "personal" && cid == "" || scope == "channel" && chanID.MatchString(cid)) {
		return "", errors.New("일정 범위 확인 필요")
	}
	return c.uploadSelected(scope, cid, key)
}
func (c *Client) UploadWikiFile(key string) (string, error) {
	return c.uploadSelected("wiki", "", key)
}
func (c *Client) uploadSelected(scope, cid, key string) (string, error) {
	t, e := c.transfer()
	if e != nil {
		return "", e
	}
	c.mu.Lock()
	s, ok := c.selected[key]
	delete(c.selected, key)
	c.mu.Unlock()
	if !ok || s.client != t.client {
		return "", errors.New("파일을 다시 선택하세요")
	}
	f, e := os.Open(s.path)
	if e != nil {
		return "", errors.New("파일을 열 수 없습니다")
	}
	defer f.Close()
	return c.uploadScoped(t, scope, cid, filepath.Base(s.path), f, key)
}
func (c *Client) uploadScoped(t transfer, scope, cid, name string, f *os.File, key string) (string, error) {
	if !validUploadScope(scope, cid) {
		return "", errors.New("첨부 대상 오류")
	}
	if scope == "wiki" {
		return c.uploadPath(t, "wiki/files?name=", name, f, key)
	}
	if scope != "" {
		return c.uploadPath(t, "schedules/files?scope="+scope+"&channel_id="+cid+"&name=", name, f, key)
	}
	return c.upload(t, cid, name, f, key)
}
