package main

import (
	"context"
	"crypto/rand"
	"errors"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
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
	if c.prepared[id] != nil {
		return nil, errors.New("전송 세션 오류")
	}
	return c.startLocked(t, id, total)
}
func (c *Client) startLocked(t *transfer, id string, total int64) (func(), error) {
	if t.client != c.http || t.csrf != c.csrf || t.csrf == "" || id == "" || c.jobs[id] != nil {
		return nil, errors.New("전송 세션 오류")
	}
	p, finish, err := c.startProgressLocked(id, total)
	if err != nil {
		return nil, err
	}
	t.job = p
	return finish, nil
}

// A pre-auth updater may register progress only after separately validating
// the pinned server under this same lock. Authenticated transfers keep their
// existing CSRF checks in startLocked.
func (c *Client) startProgressLocked(id string, total int64) (*progress, func(), error) {
	if id == "" || c.jobs[id] != nil || c.transferClosing || c.prefs.quitting.Load() {
		return nil, nil, errors.New("전송 세션 오류")
	}
	if c.jobs == nil {
		c.jobs = map[string]*progress{}
	}
	ctx, cancel := context.WithCancel(context.Background())
	p := &progress{ctx: ctx, cancel: cancel, total: total, timer: time.AfterFunc(time.Minute, cancel)}
	c.jobs[id] = p
	c.transferWG.Add(1)
	var once sync.Once
	return p, func() {
		once.Do(func() {
			p.timer.Stop()
			cancel()
			c.mu.Lock()
			if c.jobs[id] == p {
				delete(c.jobs, id)
			}
			c.mu.Unlock()
			c.transferWG.Done()
		})
	}, nil
}

func (c *Client) ActiveTransfers() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.activeTransfersLocked()
}

func (c *Client) activeTransfersLocked() int {
	n := len(c.jobs) + len(c.localSaves) + len(c.chunks)
	for _, j := range c.prepared {
		if !j.running {
			n++
		}
	}
	return n
}

func (c *Client) cancelAndWaitTransfers(timeout time.Duration) {
	c.mu.Lock()
	c.transferClosing = true // serialize Wait against all future Add calls
	c.clearChunks()
	c.mu.Unlock()
	done := make(chan struct{})
	go func() {
		c.transferWG.Wait()
		close(done)
	}()
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case <-done:
	case <-timer.C:
	}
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
	items, _ := c.selectionsWithSkipped(t, paths)
	return items
}

func (c *Client) selectionsWithSkipped(t transfer, paths []string) ([]selection, int) {
	var regular []string
	skippedFolders := 0
	for _, path := range paths {
		if strings.TrimSpace(path) == "" {
			continue
		}
		info, err := os.Stat(path)
		if err != nil {
			continue
		}
		if info.IsDir() {
			skippedFolders++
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
	if t.client != c.http || c.transferClosing || c.prefs.quitting.Load() {
		return nil, 0
	}
	if len(regular) == 0 {
		if skippedFolders > 0 {
			return []selection{{Name: "폴더는 첨부할 수 없습니다. 파일만 끌어 놓으세요."}}, 0
		}
		return nil, 0
	}
	if len(regular) > 100 {
		return []selection{{Name: "파일은 최대 100개입니다"}}, 0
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
	return out, skippedFolders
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

type DownloadDir struct{ Key, Name string }
type BatchDownloadItem struct {
	FileID, Name string
	Size         int64
}
type PreparedDownload struct {
	Key, FileID, SavedName string
	Size                   int64
}

const downloadTTL = 8 * time.Hour

type downloadDirectory struct {
	dir    string
	info   os.FileInfo
	client *http.Client
	csrf   string
	timer  *time.Timer
}
type preparedJob struct {
	choice      PreparedDownload
	dirKey      string
	dir         *downloadDirectory
	path        string
	placeholder os.FileInfo
	running     bool // protected by Client.mu
}

func (d *downloadDirectory) valid() bool {
	info, err := os.Stat(d.dir)
	return err == nil && info.IsDir() && os.SameFile(d.info, info)
}
func (d *downloadDirectory) matches(t transfer) bool {
	return d != nil && d.client == t.client && d.csrf == t.csrf
}
func (j *preparedJob) ownsPlaceholder() bool {
	if !j.dir.valid() {
		return false
	}
	st, err := os.Lstat(j.path)
	return err == nil && st.Mode().IsRegular() && st.Size() == 0 && os.SameFile(j.placeholder, st)
}
func (j *preparedJob) removePlaceholder() {
	// Do not erase a file that was replaced or filled by another program.
	if j.ownsPlaceholder() {
		_ = os.Remove(j.path)
	}
}

// All directory and job map operations are protected by c.mu. Running jobs
// own their temp cleanup; queued jobs have only the reserved placeholder.
func (c *Client) forgetDownloadLocked(key string, dir *downloadDirectory) {
	if dir == nil || c.downloadDirs[key] != dir {
		return
	}
	delete(c.downloadDirs, key)
	dir.timer.Stop()
	for jobKey, job := range c.prepared {
		if job.dir == dir {
			delete(c.prepared, jobKey)
			if job.running {
				if p := c.jobs[jobKey]; p != nil {
					p.cancel()
				}
			} else {
				job.removePlaceholder()
			}
		}
	}
}
func (c *Client) clearDownloadsLocked() {
	for key, dir := range c.downloadDirs {
		c.forgetDownloadLocked(key, dir)
	}
}

func (c *Client) PickDownloadDir() (DownloadDir, error) {
	t, err := c.transfer()
	if err != nil {
		return DownloadDir{}, err
	}
	dir, err := runtime.OpenDirectoryDialog(c.ctx, runtime.OpenDialogOptions{Title: "다운로드 폴더 선택"})
	if err != nil || dir == "" {
		return DownloadDir{}, err
	}
	return c.rememberDownloadDir(t, dir)
}

// Only the native dialog (or an in-process test) supplies this OS path.
func (c *Client) rememberDownloadDir(t transfer, dir string) (DownloadDir, error) {
	path, err := filepath.Abs(dir)
	if err != nil {
		return DownloadDir{}, err
	}
	path, err = filepath.EvalSymlinks(path)
	if err != nil {
		return DownloadDir{}, errors.New("다운로드 폴더를 확인하세요")
	}
	f, err := os.Open(path)
	if err != nil {
		return DownloadDir{}, errors.New("다운로드 폴더를 확인하세요")
	}
	info, err := f.Stat()
	_ = f.Close()
	if err != nil || !info.IsDir() {
		return DownloadDir{}, errors.New("다운로드 폴더를 확인하세요")
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.transferClosing || c.prefs.quitting.Load() || c.http != t.client || c.csrf != t.csrf || t.csrf == "" {
		return DownloadDir{}, errors.New("세션 변경")
	}
	if c.downloadDirs == nil {
		c.downloadDirs = map[string]*downloadDirectory{}
	}
	key := rand.Text()
	d := &downloadDirectory{dir: path, info: info, client: t.client, csrf: t.csrf}
	c.downloadDirs[key] = d
	d.timer = time.AfterFunc(downloadTTL, func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		c.forgetDownloadLocked(key, d)
	})
	return DownloadDir{Key: key, Name: filepath.Base(path)}, nil
}

func downloadName(name string) string {
	name = filepath.Base(strings.ReplaceAll(name, "\\", "/"))
	name = strings.Map(func(r rune) rune {
		if r < 0x20 || strings.ContainsRune("<>:\"/\\|?*", r) {
			return '_'
		}
		return r
	}, name)
	name = strings.TrimRight(name, " .")
	stem, _, _ := strings.Cut(name, ".")
	stem = strings.ToUpper(strings.TrimRight(stem, " "))
	reserved := stem == "CON" || stem == "PRN" || stem == "AUX" || stem == "NUL"
	for _, prefix := range []string{"COM", "LPT"} {
		if digits, ok := strings.CutPrefix(stem, prefix); ok {
			reserved = reserved || len([]rune(digits)) == 1 && strings.Contains("123456789¹²³", digits)
		}
	}
	if reserved || name == "" || !filepath.IsLocal(name) {
		return "download"
	}
	return name
}

// NTFS names are limited to 255 UTF-16 code units. Leave room for the suffix
// and preserve a normal extension, even for unusually long Unicode names.
func trimDownloadUnits(s string, budget int) string {
	for i, r := range s {
		budget--
		if r > 0xffff {
			budget--
		}
		if budget < 0 {
			return s[:i]
		}
	}
	return s
}
func downloadUnits(s string) int {
	n := 0
	for _, r := range s {
		n++
		if r > 0xffff {
			n++
		}
	}
	return n
}
func downloadCandidate(name string, n int) string {
	ext := filepath.Ext(name)
	if ext == name {
		ext = ""
	}
	stem := strings.TrimSuffix(name, ext)
	suffix := ""
	if n != 0 {
		suffix = " (" + strconv.Itoa(n) + ")"
	}
	ext = trimDownloadUnits(ext, 253-len(suffix))
	stem = strings.TrimRight(trimDownloadUnits(stem, 255-len(suffix)-downloadUnits(ext)), " .")
	if stem == "" {
		stem = "d"
	}
	return downloadName(stem + suffix + ext)
}

func reserveDownload(d *downloadDirectory, name string) (string, os.FileInfo, error) {
	for n := 0; n <= 9999; n++ {
		path := filepath.Join(d.dir, downloadCandidate(name, n))
		f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			if os.IsExist(err) {
				continue
			}
			// Windows can report access denied for an existing directory.
			if _, statErr := os.Lstat(path); statErr == nil {
				continue
			}
			return "", nil, err
		}
		info, err := f.Stat()
		closeErr := f.Close()
		if err != nil || closeErr != nil {
			_ = os.Remove(path)
			return "", nil, errors.New("다운로드 파일을 예약할 수 없습니다")
		}
		return path, info, nil
	}
	return "", nil, errors.New("같은 이름의 파일이 너무 많습니다")
}

func (c *Client) PrepareBatchDownloads(dirKey string, items []BatchDownloadItem) ([]PreparedDownload, error) {
	return c.prepareBatchDownloads(dirKey, items, reserveDownload)
}
func (c *Client) prepareBatchDownloads(dirKey string, items []BatchDownloadItem, reserve func(*downloadDirectory, string) (string, os.FileInfo, error)) ([]PreparedDownload, error) {
	t, err := c.transfer()
	if err != nil {
		return nil, err
	}
	if len(items) < 1 || len(items) > 100 {
		return nil, errors.New("한 번에 1~100개 파일을 선택하세요")
	}
	for _, item := range items {
		id, e := uuid.Parse(item.FileID)
		if e != nil || id.String() != item.FileID || item.Size < 0 || item.Size > maxFile {
			return nil, errors.New("파일 참조 또는 크기 오류")
		}
	}
	c.downloadMu.Lock()
	defer c.downloadMu.Unlock()
	c.mu.Lock()
	d := c.downloadDirs[dirKey]
	valid := !c.transferClosing && !c.prefs.quitting.Load() && d.matches(t) && c.http == t.client && c.csrf == t.csrf
	if valid {
		c.transferWG.Add(1)
		defer c.transferWG.Done()
	}
	c.mu.Unlock()
	if !valid || !d.valid() {
		return nil, errors.New("다운로드 폴더를 다시 선택하세요")
	}
	jobs := make([]*preparedJob, 0, len(items))
	success := false
	defer func() {
		if !success {
			for _, j := range jobs {
				j.removePlaceholder()
			}
		}
	}()
	out := make([]PreparedDownload, 0, len(items))
	for _, item := range items {
		if !d.valid() {
			return nil, errors.New("다운로드 폴더가 변경되었습니다")
		}
		path, info, err := reserve(d, downloadName(item.Name))
		if err != nil {
			return nil, errors.New("다운로드 파일을 예약할 수 없습니다")
		}
		choice := PreparedDownload{Key: rand.Text(), FileID: item.FileID, SavedName: filepath.Base(path), Size: item.Size}
		jobs = append(jobs, &preparedJob{choice: choice, dirKey: dirKey, dir: d, path: path, placeholder: info})
		out = append(out, choice)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.transferClosing || c.prefs.quitting.Load() || c.http != t.client || c.csrf != t.csrf || c.downloadDirs[dirKey] != d || !d.valid() {
		return nil, errors.New("다운로드 세션 또는 폴더가 변경되었습니다")
	}
	if c.prepared == nil {
		c.prepared = map[string]*preparedJob{}
	}
	for _, j := range jobs {
		c.prepared[j.choice.Key] = j
	}
	success = true
	return out, nil
}

func (c *Client) RunPreparedDownload(key string) error {
	t, err := c.transfer()
	if err != nil {
		return err
	}
	c.mu.Lock()
	j := c.prepared[key]
	if j == nil || j.running || !j.dir.matches(t) || c.downloadDirs[j.dirKey] != j.dir {
		c.mu.Unlock()
		return errors.New("다운로드 예약이 만료되었습니다")
	}
	// Start the progress job under the same lock as the state transition;
	// cancellation cannot fall between queued and running.
	finish, err := c.startLocked(&t, key, j.choice.Size)
	if err != nil {
		delete(c.prepared, key)
		j.removePlaceholder()
		c.mu.Unlock()
		return err
	}
	j.running = true
	c.mu.Unlock()
	defer finish()
	saved := false
	defer func() {
		if !saved {
			j.removePlaceholder()
		}
		c.mu.Lock()
		if c.prepared[key] == j {
			delete(c.prepared, key)
		}
		c.mu.Unlock()
	}()
	if !j.ownsPlaceholder() {
		return errors.New("예약한 파일 또는 폴더가 변경되었습니다")
	}
	tmp, err := c.streamDownload(t, j.choice.FileID, j.dir.dir, j.choice.Size)
	if err != nil {
		return err
	}
	defer os.Remove(tmp)
	c.mu.Lock()
	defer c.mu.Unlock()
	if t.job.ctx.Err() != nil || c.http != t.client || c.csrf != t.csrf || c.prepared[key] != j || c.downloadDirs[j.dirKey] != j.dir || !j.ownsPlaceholder() {
		return errors.New("다운로드가 취소되었거나 저장 대상이 변경되었습니다")
	}
	// Both files reside in the selected directory. Rename replaces the
	// reservation without a remove/rename gap where a competing process
	// could claim the name.
	if err = os.Rename(tmp, j.path); err != nil {
		return errors.New("다운로드 파일을 저장할 수 없습니다")
	}
	saved = true
	delete(c.prepared, key)
	return nil
}

func (c *Client) CancelPreparedDownload(key string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if j := c.prepared[key]; j != nil {
		if j.running {
			if p := c.jobs[key]; p != nil {
				p.cancel()
			}
		} else {
			delete(c.prepared, key)
			j.removePlaceholder()
		}
	}
}

func (c *Client) OpenDownloadDir(dirKey string) error {
	return c.openDownloadDir(dirKey, func(dir string) error {
		// Existing smoketest init installs testOptions; never launch Explorer
		// in that build.
		if testOptions != nil {
			return nil
		}
		cmd := exec.Command("explorer.exe", dir)
		if err := cmd.Start(); err != nil {
			return err
		}
		return cmd.Process.Release()
	})
}
func (c *Client) openDownloadDir(dirKey string, open func(string) error) error {
	t, err := c.transfer()
	if err != nil {
		return err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	d := c.downloadDirs[dirKey]
	if !d.matches(t) || c.http != t.client || c.csrf != t.csrf || !d.valid() {
		return errors.New("다운로드 폴더를 다시 선택하세요")
	}
	return open(d.dir)
}
func (c *Client) drop(x, y int, paths []string) {
	t, e := c.transfer()
	if e != nil {
		return
	}
	if items, skipped := c.selectionsWithSkipped(t, paths); len(items) > 0 {
		runtime.EventsEmit(c.ctx, "lm:drop", x, y, items, skipped)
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
func (c *Client) UploadRunbookFile(key string) (string, error) {
	return c.uploadSelected("runbook", "", key)
}
func (c *Client) UploadMemoFile(key string) (string, error) {
	return c.uploadSelected("memo", "", key)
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
	if scope == "runbook" {
		return c.uploadPath(t, "runbooks/files?name=", name, f, key)
	}
	if scope == "memo" {
		return c.uploadPath(t, "memos/files?name=", name, f, key)
	}
	if scope == "wiki" {
		return c.uploadPath(t, "wiki/files?name=", name, f, key)
	}
	if scope != "" {
		return c.uploadPath(t, "schedules/files?scope="+scope+"&channel_id="+cid+"&name=", name, f, key)
	}
	return c.upload(t, cid, name, f, key)
}
