package main

import (
	"crypto/rand"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"time"

	"github.com/google/uuid"
	"github.com/wailsapp/wails/v2/pkg/runtime"
)

const maxFile int64 = 10 << 30

var chanID = regexp.MustCompile("^[A-Z2-7]+$")

type stagedFile struct {
	file          *os.File
	name, channel string
	written       int64
	client        *http.Client
}

func (s *stagedFile) remove() { s.file.Close(); os.Remove(s.file.Name()) }
func (c *Client) clearChunks() {
	clear(c.selected)
	for _, p := range c.jobs {
		p.cancel()
	}
	for k, s := range c.chunks {
		delete(c.chunks, k)
		s.remove()
	}
}

type transfer struct {
	job          *progress
	client       *http.Client
	origin, csrf string
}

func (c *Client) transfer() (transfer, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.http == nil || c.csrf == "" {
		return transfer{}, errors.New("로그인이 필요합니다")
	}
	return transfer{nil, c.http, "https://" + c.addr, c.csrf}, nil
}
func (c *Client) current(t transfer) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.http == t.client && c.csrf == t.csrf
}
func (c *Client) transferRequest(t transfer, method, path string, body io.Reader) (*http.Response, error) {
	if !c.current(t) {
		return nil, errors.New("세션 변경")
	}
	client := *t.client
	client.Timeout = time.Minute
	if t.job != nil {
		client.Timeout = 0
	}
	req, e := http.NewRequest(method, t.origin+"/api/v1/"+path, body)
	if e != nil {
		return nil, e
	}
	if t.job != nil {
		req = req.WithContext(t.job.ctx)
		if method == "POST" {
			req.ContentLength = t.job.total
		}
	}
	req.Header.Set("Origin", t.origin)
	req.Header.Set("X-CSRF-Token", t.csrf)
	resp, e := client.Do(req)
	if e != nil {
		var invalid *tls.CertificateVerificationError
		if errors.As(e, &invalid) {
			c.mu.Lock()
			if t.client == c.http {
				c.purge()
				c.clear()
			}
			c.mu.Unlock()
		}
		return nil, errors.New("파일 연결 실패")
	}
	if resp.StatusCode == 413 {
		resp.Body.Close()
		return nil, errors.New("서버에서 허용하는 파일 크기를 초과했습니다.")
	}
	if resp.StatusCode != 200 || !c.current(t) {
		defer resp.Body.Close()
		if resp.StatusCode == 401 {
			c.mu.Lock()
			if t.client == c.http {
				c.stopSocket()
				c.purge()
			}
			c.mu.Unlock()
		}
		return nil, errors.New("파일 권한, 이름, 크기 또는 연결을 확인하세요")
	}
	return resp, nil
}
func (c *Client) upload(t transfer, cid, name string, f *os.File, key string) (string, error) {
	if !chanID.MatchString(cid) {
		return "", errors.New("채널 확인 필요")
	}
	return c.uploadPath(t, "channels/"+cid+"/files?name=", name, f, key)
}
func (c *Client) uploadPath(t transfer, path, name string, f *os.File, key string) (string, error) {
	st, e := f.Stat()
	if e != nil || !st.Mode().IsRegular() || st.Size() > maxFile {
		return "", errors.New("10GiB 이하 파일만 전송할 수 있습니다")
	}
	finish, e := c.start(&t, key, st.Size())
	if e != nil {
		return "", e
	}
	defer finish()
	resp, e := c.transferRequest(t, "POST", path+url.QueryEscape(name), meter{io.LimitReader(f, st.Size()), t.job})
	if e != nil {
		return "", e
	}
	defer resp.Body.Close()
	b, e := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if e != nil || !json.Valid(b) || !c.current(t) {
		return "", errors.New("전송 결과 확인 실패")
	}
	return string(b), nil
}
func (c *Client) BeginFile(cid, name string) (string, error) {
	if !chanID.MatchString(cid) || len(name) > 1024 {
		return "", errors.New("첨부 대상 오류")
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.http == nil || c.csrf == "" || len(c.chunks) >= 4 {
		return "", errors.New("첨부를 시작할 수 없습니다")
	}
	f, e := os.CreateTemp("", "lm-staged-*")
	if e != nil {
		return "", e
	}
	if c.chunks == nil {
		c.chunks = map[string]*stagedFile{}
	}
	id := rand.Text()
	c.chunks[id] = &stagedFile{file: f, name: name, channel: cid, client: c.http}
	time.AfterFunc(5*time.Minute, func() { c.CancelFile(id) })
	return id, nil
}
func (c *Client) CancelFile(id string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if s := c.chunks[id]; s != nil {
		delete(c.chunks, id)
		s.remove()
	}
}
func (c *Client) Chunk(id, chunk string) error {
	if len(chunk) > 360000 {
		return errors.New("청크 크기 초과")
	}
	b, e := base64.StdEncoding.DecodeString(chunk)
	if e != nil {
		return e
	}
	c.mu.Lock()
	s := c.chunks[id]
	if s == nil || s.client != c.http || s.written+int64(len(b)) > 50000000 {
		c.mu.Unlock()
		return errors.New("첨부 크기 또는 세션 오류")
	}
	s.written += int64(len(b))
	c.mu.Unlock()
	_, e = s.file.Write(b)
	return e
}
func (c *Client) FinishFile(id string) (string, error) {
	c.mu.Lock()
	s := c.chunks[id]
	delete(c.chunks, id)
	c.mu.Unlock()
	if s == nil {
		return "", errors.New("첨부 만료")
	}
	defer s.remove()
	t, e := c.transfer()
	if e != nil || t.client != s.client {
		return "", errors.New("세션 변경")
	}
	if _, e = s.file.Seek(0, 0); e != nil {
		return "", e
	}
	return c.upload(t, s.channel, s.name, s.file, id)
}
func (c *Client) Preview(id string) (string, error) {
	if _, e := uuid.Parse(id); e != nil {
		return "", e
	}
	t, e := c.transfer()
	if e != nil {
		return "", e
	}
	resp, e := c.transferRequest(t, "GET", "files/"+id+"/preview", nil)
	if e != nil {
		return "", e
	}
	defer resp.Body.Close()
	b, e := io.ReadAll(io.LimitReader(resp.Body, 5<<20))
	if e != nil || !c.current(t) {
		return "", errors.New("미리보기 실패")
	}
	return "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(b), nil
}
func (c *Client) Download(id, name, key string, size int64) error {
	if size < 0 || size > maxFile {
		return errors.New("파일 크기 오류")
	}
	if _, e := uuid.Parse(id); e != nil {
		return e
	}
	t, e := c.transfer()
	if e != nil {
		return e
	}
	if !filepath.IsLocal(name) || filepath.Base(name) != name {
		name = "download"
	}
	path, e := runtime.SaveFileDialog(c.ctx, runtime.SaveDialogOptions{Title: "첨부파일 저장", DefaultFilename: name})
	if e != nil || path == "" {
		return e
	}
	return c.saveDownload(t, id, path, key, size)
}
func (c *Client) saveDownload(t transfer, id, path, key string, size int64) error {
	finish, e := c.start(&t, key, size)
	if e != nil {
		return e
	}
	defer finish()
	resp, e := c.transferRequest(t, "GET", "files/"+id, nil)
	if e != nil {
		return e
	}
	defer resp.Body.Close()
	f, e := os.CreateTemp(filepath.Dir(path), ".lm-save-*")
	if e != nil {
		return e
	}
	defer os.Remove(f.Name())
	n, e := io.Copy(f, meter{io.LimitReader(resp.Body, maxFile+1), t.job})
	ce := f.Close()
	if e != nil || ce != nil || n > maxFile || n != size || t.job.ctx.Err() != nil || !c.current(t) {
		return errors.New("저장 실패")
	}
	return os.Rename(f.Name(), path)
}
