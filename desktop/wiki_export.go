package main

import (
	"crypto/rand"
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/wailsapp/wails/v2/pkg/runtime"
)

const wikiTransferLimit int64 = 256 << 20
const localSaveLimit int64 = 200 << 20
const localSaveTTL = 10 * time.Minute

var wikiExportFilters = map[string]string{
	"docx": "Word 문서 (*.docx)",
	"xlsx": "Excel 통합 문서 (*.xlsx)",
	"txt":  "텍스트 파일 (*.txt)",
	"md":   "마크다운 (*.md)",
}

func validWikiExport(pageID, format, key string) bool {
	id, e := uuid.Parse(pageID)
	return e == nil && id.String() == pageID && wikiExportFilters[format] != "" && key != "" && len(key) <= 1024
}
func wikiSaveName(name, ext string) string {
	name = downloadCandidate(downloadName(name), 0)
	if !strings.EqualFold(filepath.Ext(name), "."+ext) {
		name = downloadCandidate(name+"."+ext, 0)
	}
	return name
}
func (c *Client) ExportWiki(pageID, format string, includeTree bool, defaultName, key string) (string, error) {
	if !validWikiExport(pageID, format, key) {
		return "", errors.New("내보내기 요청 오류")
	}
	t, e := c.transfer()
	if e != nil {
		return "", e
	}
	ext, label := format, wikiExportFilters[format]
	if includeTree && strings.HasSuffix(strings.ToLower(defaultName), ".zip") {
		ext, label = "zip", "ZIP 압축 파일 (*.zip)"
	}
	path, e := runtime.SaveFileDialog(c.ctx, runtime.SaveDialogOptions{
		Title: "위키 문서 내보내기", DefaultFilename: wikiSaveName(defaultName, ext),
		Filters: []runtime.FileFilter{{DisplayName: label, Pattern: "*." + ext}},
	})
	if e != nil || path == "" {
		return "", e
	}
	if e = c.exportWikiToPath(t, pageID, format, includeTree, path, key); e != nil {
		return "", e
	}
	return filepath.Base(path), nil
}

// Only the native dialog (or an in-process test) supplies path. Do not expose
// an arbitrary filesystem-write binding to the renderer.
func (c *Client) exportWikiToPath(t transfer, pageID, format string, includeTree bool, path, key string) error {
	if !validWikiExport(pageID, format, key) || path == "" {
		return errors.New("내보내기 요청 오류")
	}
	tree := "0"
	if includeTree {
		tree = "1"
	}
	return c.exportToPath(t, "wiki/pages/"+pageID+"/export?format="+format+"&tree="+tree, path, key, ".lm-export-*", wikiTransferLimit)
}

func (c *Client) exportToPath(t transfer, endpoint, path, key, pattern string, limit int64) error {
	finish, e := c.start(&t, key, 0)
	if e != nil {
		return e
	}
	defer finish()
	resp, e := c.transferRequest(t, "GET", endpoint, nil)
	if e != nil {
		return e
	}
	defer resp.Body.Close()
	if resp.ContentLength > limit {
		return errors.New("내보내기 크기 한도 초과")
	}
	c.mu.Lock()
	if resp.ContentLength > 0 {
		t.job.total = resp.ContentLength
	}
	c.mu.Unlock()
	f, e := os.CreateTemp(filepath.Dir(path), pattern)
	if e != nil {
		return e
	}
	defer os.Remove(f.Name())
	n, e := io.Copy(f, meter{io.LimitReader(resp.Body, limit+1), t.job})
	if e == nil && n <= limit {
		e = f.Sync()
	}
	ce := f.Close()
	if e != nil || ce != nil || n > limit || resp.ContentLength >= 0 && n != resp.ContentLength {
		return errors.New("내보내기 저장 실패")
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.http != t.client || c.csrf != t.csrf || t.job.ctx.Err() != nil {
		return errors.New("내보내기가 취소되었거나 세션이 변경되었습니다")
	}
	return os.Rename(f.Name(), path)
}

type localSave struct {
	file    *os.File
	target  string
	client  *http.Client
	csrf    string
	written int64
	timer   *time.Timer
}

func (s *localSave) remove() {
	if s.timer != nil {
		s.timer.Stop()
	}
	_ = s.file.Close()
	_ = os.Remove(s.file.Name())
}
func (c *Client) clearLocalSavesLocked() {
	for id, s := range c.localSaves {
		delete(c.localSaves, id)
		s.remove()
	}
}
func (c *Client) BeginLocalSave(defaultName, filterLabel, filterPattern string) (string, error) {
	t, e := c.transfer()
	if e != nil {
		return "", e
	}
	if len(defaultName) > 4096 || len(filterLabel) > 200 || len(filterPattern) > 100 {
		return "", errors.New("저장 이름 또는 형식 오류")
	}
	c.mu.Lock()
	full := len(c.localSaves) >= 4
	c.mu.Unlock()
	if full {
		return "", errors.New("동시 저장 한도 초과")
	}
	path, e := runtime.SaveFileDialog(c.ctx, localSaveOptions(defaultName, filterLabel, filterPattern))
	if e != nil || path == "" {
		return "", e
	}
	return c.beginLocalSaveToPath(t, path)
}

func localSaveOptions(defaultName, filterLabel, filterPattern string) runtime.SaveDialogOptions {
	opts := runtime.SaveDialogOptions{Title: "위키 문서 내보내기"}
	switch filterPattern {
	case "*.csv":
		opts.Title = "CSV 파일 저장"
	case "*.json":
		opts.Title = "다이어그램 JSON 저장"
	}
	switch filterPattern {
	case "*.png", "*.zip", "*.csv", "*.json":
		opts.DefaultFilename = wikiSaveName(defaultName, strings.TrimPrefix(filterPattern, "*."))
	default:
		opts.DefaultFilename = downloadCandidate(downloadName(defaultName), 0)
	}
	if filterPattern != "" {
		opts.Filters = []runtime.FileFilter{{DisplayName: filterLabel, Pattern: filterPattern}}
	}
	return opts
}

func (c *Client) beginLocalSaveToPath(t transfer, path string) (string, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if path == "" || c.http == nil || c.http != t.client || c.csrf == "" || c.csrf != t.csrf || len(c.localSaves) >= 4 || c.transferClosing || c.prefs.quitting.Load() {
		return "", errors.New("저장을 시작할 수 없습니다")
	}
	f, e := os.CreateTemp(filepath.Dir(path), ".lm-local-save-*")
	if e != nil {
		return "", e
	}
	if c.localSaves == nil {
		c.localSaves = map[string]*localSave{}
	}
	id := rand.Text()
	s := &localSave{file: f, target: path, client: t.client, csrf: t.csrf}
	c.localSaves[id] = s
	s.timer = time.AfterFunc(localSaveTTL, func() { c.CancelLocalSave(id) })
	return id, nil
}
func (c *Client) WriteLocalSaveChunk(id, b64Chunk string) error {
	if len(b64Chunk) > 360000 {
		return errors.New("청크 크기 초과")
	}
	b, e := base64.StdEncoding.DecodeString(b64Chunk)
	if e != nil {
		return e
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	s := c.localSaves[id]
	if s == nil || s.client != c.http || s.csrf != c.csrf || s.csrf == "" {
		return errors.New("저장 세션 만료")
	}
	if int64(len(b)) > localSaveLimit-s.written {
		return errors.New("내보내기 크기 한도 초과")
	}
	n, e := s.file.Write(b)
	s.written += int64(n)
	if e != nil || n != len(b) {
		delete(c.localSaves, id)
		s.remove()
		return errors.New("저장 실패")
	}
	return nil
}
func (c *Client) FinishLocalSave(id string) (string, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	s := c.localSaves[id]
	if s == nil {
		return "", errors.New("저장 세션 만료")
	}
	delete(c.localSaves, id)
	defer s.remove()
	if s.client != c.http || s.csrf != c.csrf || s.csrf == "" {
		return "", errors.New("세션 변경")
	}
	if e := s.file.Sync(); e != nil {
		return "", e
	}
	if e := s.file.Close(); e != nil {
		return "", e
	}
	if e := os.Rename(s.file.Name(), s.target); e != nil {
		return "", e
	}
	return filepath.Base(s.target), nil
}
func (c *Client) CancelLocalSave(id string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if s := c.localSaves[id]; s != nil {
		delete(c.localSaves, id)
		s.remove()
	}
}
