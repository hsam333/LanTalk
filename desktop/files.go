package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/wailsapp/wails/v2/pkg/runtime"
)

const maxFile int64 = 10 << 30

var chanID = regexp.MustCompile("^[A-Z2-7]+$")

type stagedFile struct {
	file                       *os.File
	name, channel, scope, csrf string
	written                    int64
	client                     *http.Client
}

func (s *stagedFile) remove() { s.file.Close(); os.Remove(s.file.Name()) }
func (c *Client) clearChunks() {
	c.cancelWikiOriginalLocked()
	c.clearLocalSavesLocked()
	clear(c.selected)
	c.clearDownloadsLocked()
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
	if c.http == nil || c.csrf == "" || c.transferClosing || c.prefs.quitting.Load() {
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
	return c.transferRequestContext(context.Background(), t, method, path, body)
}
func (c *Client) transferRequestContext(ctx context.Context, t transfer, method, path string, body io.Reader) (*http.Response, error) {
	if !c.current(t) {
		return nil, errors.New("연결이 변경됐습니다")
	}
	client := *t.client
	client.Timeout = time.Minute
	if t.job != nil {
		client.Timeout = 0
	}
	req, e := http.NewRequestWithContext(ctx, method, t.origin+"/api/v1/"+path, body)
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
			return nil, errServerCertificate
		}
		if errors.Is(e, context.Canceled) || errors.Is(req.Context().Err(), context.Canceled) {
			return nil, errors.New("파일 전송이 취소되었습니다.")
		}
		if requestTimedOut(e) {
			return nil, errors.New("파일 전송 응답 시간이 초과되었습니다. 네트워크를 확인한 뒤 다시 시도하세요.")
		}
		return nil, errors.New("파일 서버와 연결할 수 없습니다. 네트워크 상태를 확인하세요.")
	}
	if resp.StatusCode == http.StatusOK && c.current(t) {
		return resp, nil
	}
	defer resp.Body.Close()
	// Bound the drain even for a stale download. The extra byte detects truncation.
	const limit = 4096
	data, readErr := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	c.mu.Lock()
	current := c.http == t.client && c.csrf == t.csrf
	if current && resp.StatusCode == http.StatusUnauthorized {
		c.stopSocket()
		c.purge()
	}
	c.mu.Unlock()
	if !current {
		return nil, errors.New("연결이 변경됐습니다")
	}
	switch resp.StatusCode {
	case http.StatusUnauthorized:
		return nil, errors.New("로그인이 만료되었습니다. 다시 로그인하세요.")
	case http.StatusRequestEntityTooLarge:
		// Only the size error may carry a server-specific limit.
		var reply struct{ Error string }
		if readErr == nil && len(data) <= limit && utf8.Valid(data) && json.Unmarshal(data, &reply) == nil {
			msg := reply.Error
			if strings.TrimSpace(msg) != "" && utf8.RuneCountInString(msg) <= 160 &&
				!strings.ContainsAny(msg, "<>\uFFFD") && strings.IndexFunc(msg, unicode.IsControl) < 0 {
				return nil, errors.New(msg)
			}
		}
		return nil, errors.New("서버에서 허용하는 파일 크기를 초과했습니다.")
	case http.StatusBadRequest:
		return nil, errors.New("파일 이름이나 형식을 확인하세요.")
	case http.StatusForbidden, http.StatusNotFound:
		return nil, errors.New("파일에 접근할 수 없거나 삭제된 파일입니다.")
	case http.StatusInternalServerError, http.StatusInsufficientStorage:
		return nil, errors.New("서버에서 파일을 처리하지 못했습니다. 서버 디스크 용량과 권한을 확인하세요.")
	default:
		return nil, errors.New("파일 처리에 실패했습니다. 잠시 후 다시 시도하세요.")
	}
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
	return c.BeginScopedFile("", cid, name)
}
func validUploadScope(scope, cid string) bool {
	return (scope == "" || scope == "channel") && chanID.MatchString(cid) || (scope == "wiki" || scope == "runbook" || scope == "memo" || scope == "personal") && cid == ""
}
func (c *Client) BeginScopedFile(scope, cid, name string) (string, error) {
	if !validUploadScope(scope, cid) || len(name) > 1024 {
		return "", errors.New("첨부 대상 오류")
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.http == nil || c.csrf == "" || len(c.chunks) >= 4 || c.transferClosing || c.prefs.quitting.Load() {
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
	c.chunks[id] = &stagedFile{file: f, name: name, channel: cid, scope: scope, csrf: c.csrf, client: c.http}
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
	defer c.mu.Unlock()
	s := c.chunks[id]
	if s == nil || s.client != c.http || s.csrf != c.csrf || s.written+int64(len(b)) > 50000000 {
		return errors.New("첨부 크기 또는 세션 오류")
	}
	n, e := s.file.Write(b)
	s.written += int64(n)
	return e
}
func (c *Client) FinishFile(id string) (string, error) {
	c.mu.Lock()
	s := c.chunks[id]
	if c.transferClosing || c.prefs.quitting.Load() {
		s = nil // leave staged file for shutdown cleanup
	} else if s != nil {
		c.transferWG.Add(1)
		defer c.transferWG.Done()
		delete(c.chunks, id)
	}
	c.mu.Unlock()
	if s == nil {
		return "", errors.New("첨부 만료")
	}
	defer s.remove()
	t, e := c.transfer()
	if e != nil || t.client != s.client || t.csrf != s.csrf {
		return "", errors.New("세션 변경")
	}
	if _, e = s.file.Seek(0, 0); e != nil {
		return "", e
	}
	return c.uploadScoped(t, s.scope, s.channel, s.name, s.file, id)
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

const maxTextPreview = 1 << 20

// PreviewText preserves the original encoding for the shared frontend decoder.
func (c *Client) PreviewText(id string) (string, error) {
	u, err := uuid.Parse(id)
	if err != nil {
		return "", err
	}
	t, err := c.transfer()
	if err != nil {
		return "", err
	}
	resp, err := c.transferRequest(t, "GET", "files/"+u.String(), nil)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	const tooLarge = "미리보기는 1MB 이하 텍스트 파일만 지원합니다."
	if resp.ContentLength > maxTextPreview {
		// Never drain a potentially multi-gigabyte download in full.
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		return "", errors.New(tooLarge)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, maxTextPreview+1))
	if len(b) > maxTextPreview {
		return "", errors.New(tooLarge)
	}
	if err != nil || !c.current(t) {
		return "", errors.New("미리보기 실패")
	}
	return base64.StdEncoding.EncodeToString(b), nil
}

func (c *Client) cancelWikiOriginalLocked() {
	c.originalGeneration++
	if c.originalCancel != nil {
		c.originalCancel()
		c.originalCancel = nil
	}
}
func (c *Client) CancelWikiOriginalImage() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.cancelWikiOriginalLocked()
}
func (c *Client) WikiOriginalImage(pageID, fileID string) (string, error) {
	valid := func(id string) bool { u, e := uuid.Parse(id); return e == nil && u.String() == id }
	if !valid(fileID) || pageID != "" && !valid(pageID) {
		return "", errors.New("이미지 참조 오류")
	}
	t, e := c.transfer()
	if e != nil {
		return "", e
	}
	c.mu.Lock()
	if c.http != t.client || c.csrf != t.csrf {
		c.mu.Unlock()
		return "", errors.New("세션 변경")
	}
	c.cancelWikiOriginalLocked()
	ctx, cancel := context.WithCancel(context.Background())
	c.originalCancel = cancel
	generation := c.originalGeneration
	c.mu.Unlock()
	defer func() {
		cancel()
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.originalGeneration == generation {
			c.originalCancel = nil
		}
	}()
	path := "wiki/files/" + fileID + "/original"
	if pageID != "" {
		path = "wiki/pages/" + pageID + "/files/" + fileID + "/original"
	}
	resp, e := c.transferRequestContext(ctx, t, "GET", path, nil)
	if e != nil {
		return "", e
	}
	defer resp.Body.Close()
	const limit = 8 << 20
	if resp.ContentLength > limit {
		return "", errors.New("원본 이미지 크기 한도 초과")
	}
	b, e := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if e != nil || len(b) > limit || resp.ContentLength >= 0 && int64(len(b)) != resp.ContentLength {
		return "", errors.New("원본 이미지 크기 또는 연결 오류")
	}
	cfg, kind, e := image.DecodeConfig(bytes.NewReader(b))
	if e != nil || kind != "png" && kind != "jpeg" || resp.Header.Get("Content-Type") != "image/"+kind || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > 8192 || cfg.Height > 8192 || int64(cfg.Width)*int64(cfg.Height) > 12000000 {
		return "", errors.New("원본 이미지 형식 또는 크기 오류")
	}
	result := "data:image/" + kind + ";base64," + base64.StdEncoding.EncodeToString(b)
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.http != t.client || c.csrf != t.csrf || c.originalGeneration != generation || ctx.Err() != nil {
		return "", errors.New("이미지 요청 취소")
	}
	return result, nil
}
func (c *Client) Download(id, name, key string, size int64) error {
	_, err := c.DownloadFile(id, name, key, size)
	return err
}

// DownloadFile returns false with no error only when the picker was dismissed.
func (c *Client) DownloadFile(id, name, key string, size int64) (bool, error) {
	return c.downloadFile(id, name, key, size, runtime.SaveFileDialog)
}

func (c *Client) downloadFile(id, name, key string, size int64, pick func(context.Context, runtime.SaveDialogOptions) (string, error)) (bool, error) {
	if size < 0 || size > maxFile {
		return false, errors.New("파일 크기 오류")
	}
	if _, e := uuid.Parse(id); e != nil {
		return false, errors.New("파일 참조 오류")
	}
	t, e := c.transfer()
	if e != nil {
		return false, e
	}
	if !filepath.IsLocal(name) || filepath.Base(name) != name {
		name = "download"
	}
	path, e := pick(c.ctx, runtime.SaveDialogOptions{Title: "첨부파일 저장", DefaultFilename: name})
	if e != nil {
		return false, errors.New("저장 위치를 선택할 수 없습니다.")
	}
	if path == "" {
		return false, nil
	}
	e = c.saveDownload(t, id, path, key, size)
	return e == nil, e
}
func (c *Client) saveDownload(t transfer, id, path, key string, size int64) error {
	finish, e := c.start(&t, key, size)
	if e != nil {
		return e
	}
	defer finish()
	tmp, e := c.streamDownload(t, id, filepath.Dir(path), size)
	if e != nil {
		return e
	}
	defer os.Remove(tmp)
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.http != t.client || c.csrf != t.csrf || t.job.ctx.Err() != nil {
		return errors.New("저장 실패")
	}
	if e = os.Rename(tmp, path); e != nil {
		return errors.New("다운로드 파일을 저장할 수 없습니다.")
	}
	return nil
}

// Shared streaming path for single and prepared downloads. Only a complete,
// size-verified file is handed to the caller for final rename.
func (c *Client) streamDownload(t transfer, id, dir string, size int64) (string, error) {
	if size < 0 || size > maxFile {
		return "", errors.New("파일 크기 오류")
	}
	resp, e := c.transferRequest(t, "GET", "files/"+id, nil)
	if e != nil {
		return "", e
	}
	defer resp.Body.Close()
	f, e := os.CreateTemp(dir, ".lm-save-*")
	if e != nil {
		return "", errors.New("저장 폴더의 용량과 권한을 확인하세요.")
	}
	complete := false
	defer func() {
		if !complete {
			_ = os.Remove(f.Name())
		}
	}()
	n, e := io.Copy(f, meter{io.LimitReader(resp.Body, size+1), t.job})
	ce := f.Close()
	if e != nil || ce != nil || n != size || t.job.ctx.Err() != nil || !c.current(t) {
		return "", errors.New("저장 실패")
	}
	complete = true
	return f.Name(), nil
}
