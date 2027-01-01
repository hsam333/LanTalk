package main

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"localmessenger/internal/clientupdate"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"

	wruntime "github.com/wailsapp/wails/v2/pkg/runtime"
	"golang.org/x/sys/windows"
)

const clientVersion = "0.43.0.0"

type UpdateInfo struct {
	Available, Needed, CanApply                            bool
	BlockedReason, CurrentVersion, Version, Arch, Filename string
	Size                                                   int64
	SHA256                                                 string
}
type updateManifest struct {
	Available     bool   `json:"available"`
	ServerVersion string `json:"server_version"`
	Version       string `json:"version"`
	Arch          string `json:"arch"`
	Filename      string `json:"filename"`
	Size          int64  `json:"size"`
	SHA256        string `json:"sha256"`
}

func compareVersions(a, b string) (int, bool) { return clientupdate.Compare(a, b) }
func validUpdateArch(arch string) bool        { return arch == "amd64" || arch == "arm64" }
func (m updateManifest) validated(arch, current string) (UpdateInfo, error) {
	info := UpdateInfo{Available: m.Available, CurrentVersion: current, Version: m.Version, Arch: m.Arch, Filename: m.Filename, Size: m.Size, SHA256: strings.ToLower(m.SHA256)}
	if m.Arch != arch || !validUpdateArch(arch) {
		return UpdateInfo{}, errors.New("업데이트 아키텍처 오류")
	}
	if _, ok := compareVersions(m.ServerVersion, current); !ok {
		return UpdateInfo{}, errors.New("서버 버전 형식 오류")
	}
	if !m.Available {
		return info, nil
	}
	order, ok := compareVersions(m.Version, current)
	raw, e := hex.DecodeString(m.SHA256)
	if !ok || m.ServerVersion != m.Version || m.Filename != clientupdate.Filename(m.Version) || e != nil || len(raw) != 32 || m.Size < clientupdate.MinSize || m.Size > clientupdate.MaxSize {
		return UpdateInfo{}, errors.New("업데이트 정보가 올바르지 않습니다")
	}
	info.Needed = order > 0
	return info, nil
}
func (c *Client) pinnedServer() (*http.Client, string, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.http == nil || c.addr == "" {
		return nil, "", errors.New("먼저 신뢰할 서버를 확인하세요")
	}
	return c.http, c.addr, nil
}
func (c *Client) pinnedMatchesLocked(client *http.Client, addr string) bool {
	return client != nil && c.http == client && addr != "" && c.addr == addr
}
func (c *Client) pinnedMatches(client *http.Client, addr string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.pinnedMatchesLocked(client, addr)
}
func (c *Client) updateConnectionError(ctx context.Context, client *http.Client, addr string, err error) {
	if ctx.Err() != nil || errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		return
	}
	var verify *tls.CertificateVerificationError
	var unknown x509.UnknownAuthorityError
	var invalid x509.CertificateInvalidError
	var host x509.HostnameError
	var record tls.RecordHeaderError
	var alert tls.AlertError
	var network *net.OpError
	var netErr net.Error
	// VerifyConnection errors (including application pin mismatches) can
	// arrive as opaque errors. Fail closed on unexpected transport errors,
	// but preserve a trusted connection for ordinary offline/timeouts.
	tlsFailure := errors.As(err, &verify) || errors.As(err, &unknown) || errors.As(err, &invalid) || errors.As(err, &host) || errors.As(err, &record) || errors.As(err, &alert)
	if !tlsFailure && (errors.As(err, &network) || errors.As(err, &netErr) && netErr.Timeout()) {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.pinnedMatchesLocked(client, addr) {
		c.purge()
		c.clear()
	}
}
func (c *Client) updateRequest(ctx context.Context, serverClient *http.Client, addr, endpoint, arch string, timeout time.Duration) (*http.Response, error) {
	if !c.pinnedMatches(serverClient, addr) || !validUpdateArch(arch) {
		return nil, errors.New("서버 연결이 변경되었습니다")
	}
	if endpoint != "client-update" && endpoint != "client-update/binary" {
		return nil, errors.New("업데이트 경로 오류")
	}
	base, e := url.Parse("https://" + addr)
	if e != nil || base.Host != addr || base.User != nil || base.Path != "" || base.RawQuery != "" || base.Fragment != "" {
		return nil, errors.New("서버 주소 오류")
	}
	req, e := http.NewRequestWithContext(ctx, "GET", base.String()+"/api/v1/"+endpoint+"?arch="+arch, nil)
	if e != nil {
		return nil, e
	}
	req.Header.Set("Origin", base.String())
	// The pinned transport is retained, but never send login cookies, CSRF,
	// or credentials to public update endpoints. Redirects are not allowed.
	client := *serverClient
	client.Jar = nil
	client.Timeout = timeout
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, e := client.Do(req)
	if e != nil {
		c.updateConnectionError(ctx, serverClient, addr, e)
		return nil, errors.New("보안 업데이트 연결에 실패했습니다")
	}
	if resp.StatusCode != http.StatusOK || resp.TLS == nil || !c.pinnedMatches(serverClient, addr) {
		resp.Body.Close()
		return nil, errors.New("업데이트 응답을 확인할 수 없습니다")
	}
	return resp, nil
}
func (c *Client) fetchUpdateInfo(ctx context.Context, s *http.Client, addr, arch, current string) (UpdateInfo, error) {
	resp, e := c.updateRequest(ctx, s, addr, "client-update", arch, 10*time.Second)
	if e != nil {
		return UpdateInfo{}, e
	}
	defer resp.Body.Close()
	b, e := io.ReadAll(io.LimitReader(resp.Body, 16385))
	var m updateManifest
	if e != nil || len(b) > 16384 || json.Unmarshal(b, &m) != nil || !c.pinnedMatches(s, addr) {
		return UpdateInfo{}, errors.New("업데이트 응답 형식 오류")
	}
	return m.validated(arch, current)
}
func canWriteDir(dir string) bool {
	f, e := os.CreateTemp(dir, ".lm-update-probe-*")
	if e != nil {
		return false
	}
	ce := f.Close()
	re := os.Remove(f.Name())
	return ce == nil && re == nil
}
func (c *Client) autoBlockLocked() string {
	switch {
	case c.popout != "":
		return "popout"
	case c.updatedFrom != "":
		return "updated_once"
	case testOptions != nil:
		return "smoketest"
	default:
		return ""
	}
}
func (c *Client) checkClientUpdateAt(ctx context.Context, s *http.Client, addr, arch, current, exeDir string) (UpdateInfo, error) {
	info, e := c.fetchUpdateInfo(ctx, s, addr, arch, current)
	if e != nil {
		return UpdateInfo{}, e
	}
	c.mu.Lock()
	if !c.pinnedMatchesLocked(s, addr) {
		c.mu.Unlock()
		return UpdateInfo{}, errors.New("서버 연결이 변경되었습니다")
	}
	info.BlockedReason = c.autoBlockLocked()
	c.mu.Unlock()
	if info.BlockedReason == "" && !canWriteDir(exeDir) {
		info.BlockedReason = "read_only_dir"
	}
	info.CanApply = info.BlockedReason == ""
	return info, nil
}
func (c *Client) CheckClientUpdate() (UpdateInfo, error) {
	s, addr, e := c.pinnedServer()
	if e != nil {
		return UpdateInfo{}, e
	}
	exe, e := os.Executable()
	if e != nil {
		return UpdateInfo{}, e
	}
	return c.checkClientUpdateAt(context.Background(), s, addr, runtime.GOARCH, clientVersion, filepath.Dir(exe))
}

type updateJob struct {
	c      *Client
	client *http.Client
	addr   string
	p      *progress
	finish func()
}

func (c *Client) beginUpdate(ctx context.Context, s *http.Client, addr, key string) (*updateJob, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.pinnedMatchesLocked(s, addr) || c.updateRunning || c.prepared[key] != nil || ctx.Err() != nil {
		return nil, errors.New("업데이트를 시작할 수 없습니다")
	}
	p, finish, e := c.startProgressLocked(key, 0)
	if e != nil {
		return nil, e
	}
	c.updateRunning = true
	stop := context.AfterFunc(ctx, p.cancel)
	return &updateJob{c, s, addr, p, func() {
		stop()
		finish()
		c.mu.Lock()
		c.updateRunning = false
		c.mu.Unlock()
	}}, nil
}
func (j *updateJob) ready(info UpdateInfo) error {
	j.c.mu.Lock()
	defer j.c.mu.Unlock()
	if !j.c.pinnedMatchesLocked(j.client, j.addr) || j.p.ctx.Err() != nil || !info.Available || !info.Needed {
		return errors.New("업데이트가 필요하지 않거나 연결이 변경되었습니다")
	}
	j.p.total = info.Size
	j.p.timer.Reset(time.Minute)
	return nil
}

type stagedUpdate struct {
	job  *updateJob
	info UpdateInfo
	temp string
	st   os.FileInfo
	dir  os.FileInfo
}

func (s *stagedUpdate) close() {
	if s.temp != "" {
		d, de := os.Stat(filepath.Dir(s.temp))
		st, se := os.Lstat(s.temp)
		if de == nil && se == nil && os.SameFile(s.dir, d) && os.SameFile(s.st, st) && st.Mode().IsRegular() {
			_ = os.Remove(s.temp)
		}
	}
	s.job.finish()
}
func (j *updateJob) download(info UpdateInfo, dir string) (*stagedUpdate, error) {
	if e := j.ready(info); e != nil {
		return nil, e
	}
	dirInfo, e := os.Stat(dir)
	if e != nil || !dirInfo.IsDir() {
		return nil, errors.New("저장 폴더를 확인하세요")
	}
	f, e := os.CreateTemp(dir, ".lm-update-*.tmp")
	if e != nil {
		return nil, e
	}
	path := f.Name()
	ok := false
	defer func() {
		f.Close()
		if !ok {
			_ = os.Remove(path)
		}
	}()
	resp, e := j.c.updateRequest(j.p.ctx, j.client, j.addr, "client-update/binary", info.Arch, 0)
	if e != nil {
		return nil, e
	}
	defer resp.Body.Close()
	if resp.ContentLength >= 0 && resp.ContentLength != info.Size {
		return nil, errors.New("업데이트 파일 크기 불일치")
	}
	if h := resp.Header.Get("X-LanTalk-SHA256"); h != "" && !strings.EqualFold(h, info.SHA256) {
		return nil, errors.New("업데이트 해시 불일치")
	}
	if v := resp.Header.Get("X-LanTalk-Version"); v != "" && v != info.Version {
		return nil, errors.New("업데이트 버전 불일치")
	}
	h := sha256.New()
	n, e := io.Copy(io.MultiWriter(f, h), meter{io.LimitReader(resp.Body, info.Size+1), j.p})
	if e != nil || n != info.Size || fmt.Sprintf("%x", h.Sum(nil)) != info.SHA256 {
		return nil, errors.New("업데이트 파일 검증 실패 (SHA-256)")
	}
	if e = f.Sync(); e != nil {
		return nil, e
	}
	arch, version, e := clientupdate.Inspect(f, n)
	if e != nil || arch != info.Arch || version != info.Version {
		return nil, errors.New("업데이트 실행 파일 검증 실패 (PE)")
	}
	st, e := f.Stat()
	if e != nil {
		return nil, e
	}
	if e = f.Close(); e != nil {
		return nil, e
	}
	if !j.c.pinnedMatches(j.client, j.addr) || j.p.ctx.Err() != nil {
		return nil, errors.New("업데이트가 취소되었거나 연결이 변경되었습니다")
	}
	ok = true
	return &stagedUpdate{j, info, path, st, dirInfo}, nil
}

// Testable core: fetch the manifest afresh, then verify the exact downloaded
// bytes before returning any staged file. The caller owns close() and may
// install without launching when exercising the core in tests.
func (c *Client) stageVerifiedUpdate(ctx context.Context, serverClient *http.Client, addr, exeDir, currentExe, expectedArch, currentVer, key string) (*stagedUpdate, error) {
	if exeDir == "" || currentExe == "" {
		return nil, errors.New("실행 파일 경로 오류")
	}
	j, e := c.beginUpdate(ctx, serverClient, addr, key)
	if e != nil {
		return nil, e
	}
	info, e := c.fetchUpdateInfo(j.p.ctx, serverClient, addr, expectedArch, currentVer)
	if e != nil {
		j.finish()
		return nil, e
	}
	s, e := j.download(info, exeDir)
	if e != nil {
		j.finish()
		return nil, e
	}
	return s, nil
}

func sameDir(a, b string) bool {
	x, e := os.Stat(a)
	y, f := os.Stat(b)
	return e == nil && f == nil && x.IsDir() && y.IsDir() && os.SameFile(x, y)
}
func samePath(a, b string) bool {
	a, e := filepath.Abs(a)
	b, f := filepath.Abs(b)
	return e == nil && f == nil && strings.EqualFold(a, b)
}

func regularUpdatePath(path string, st os.FileInfo) bool {
	p, e := windows.UTF16PtrFromString(path)
	if e != nil || st == nil || !st.Mode().IsRegular() {
		return false
	}
	attr, e := windows.GetFileAttributes(p)
	return e == nil && attr&windows.FILE_ATTRIBUTE_REPARSE_POINT == 0
}

// Re-open the staged file without write sharing and rehash it immediately
// before installation. Share deletion so the verified handle may remain open
// across the atomic rename; reject any path/identity changes.
func (s *stagedUpdate) lockVerified() (*os.File, error) {
	p, e := windows.UTF16PtrFromString(s.temp)
	if e != nil {
		return nil, e
	}
	h, e := windows.CreateFile(p, windows.GENERIC_READ, windows.FILE_SHARE_READ|windows.FILE_SHARE_DELETE, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if e != nil {
		return nil, e
	}
	f := os.NewFile(uintptr(h), s.temp)
	if f == nil {
		windows.CloseHandle(h)
		return nil, errors.New("invalid update handle")
	}
	valid := false
	defer func() {
		if !valid {
			f.Close()
		}
	}()
	var attrs windows.ByHandleFileInformation
	st, e := f.Stat()
	if e != nil || !os.SameFile(s.st, st) || st.Size() != s.info.Size || windows.GetFileInformationByHandle(h, &attrs) != nil || attrs.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
		return nil, errors.New("update file changed")
	}
	hash := sha256.New()
	n, e := io.Copy(hash, io.LimitReader(f, s.info.Size+1))
	if e != nil || n != s.info.Size || fmt.Sprintf("%x", hash.Sum(nil)) != s.info.SHA256 {
		return nil, errors.New("update SHA-256 changed")
	}
	actual, e := os.Lstat(s.temp)
	if e != nil || !regularUpdatePath(s.temp, actual) || !os.SameFile(st, actual) {
		return nil, errors.New("update file changed")
	}
	valid = true
	return f, nil
}

// Must hold Client.mu: pin, cancellation, competing jobs and replacement are
// checked atomically with the final rename/launch decision.
func (s *stagedUpdate) installLocked(target, currentExe string, automatic bool) (string, error) {
	j := s.job
	if !j.c.pinnedMatchesLocked(j.client, j.addr) || j.p.ctx.Err() != nil || s.temp == "" {
		return "", errors.New("업데이트가 취소되었거나 연결이 변경되었습니다")
	}
	if automatic && (j.c.autoBlockLocked() != "" || !sameDir(filepath.Dir(target), filepath.Dir(currentExe)) || !strings.EqualFold(filepath.Base(target), s.info.Filename)) {
		return "", errors.New("자동 업데이트 대상 오류")
	}
	d, e := os.Stat(filepath.Dir(target))
	st, se := os.Lstat(s.temp)
	if e != nil || !os.SameFile(s.dir, d) || se != nil || !st.Mode().IsRegular() || !os.SameFile(s.st, st) || st.Size() != s.info.Size || !st.ModTime().Equal(s.st.ModTime()) {
		return "", errors.New("저장 파일 또는 폴더가 변경되었습니다")
	}
	verified, e := s.lockVerified()
	if e != nil {
		return "", e
	}
	defer verified.Close()
	if j.p.ctx.Err() != nil {
		return "", j.p.ctx.Err()
	}
	old, e := os.Stat(currentExe)
	if e != nil || !old.Mode().IsRegular() {
		return "", errors.New("현재 실행 파일을 확인할 수 없습니다")
	}
	same := samePath(target, currentExe)
	// Existing user-approved targets may be overwritten, but never follow
	// symlinks/reparse points, directories, or alternate hard links to self.
	if dst, e := os.Lstat(target); e == nil {
		if !regularUpdatePath(target, dst) || os.SameFile(old, dst) && !same {
			return "", errors.New("저장 대상이 올바르지 않습니다")
		}
	} else if !os.IsNotExist(e) {
		return "", e
	}
	if same && !automatic {
		return "", errors.New("실행 중인 파일에는 수동 저장할 수 없습니다")
	}
	oldForCleanup := currentExe
	if same {
		// Unique sibling ending in .exe meets the new process's strict
		// cleanup allowlist. If replacing/launching fails restore the old
		// running executable at its original path.
		f, e := os.CreateTemp(filepath.Dir(currentExe), "lantalk-desktop-old-*.exe")
		if e != nil {
			return "", e
		}
		backup := f.Name()
		if e = f.Close(); e != nil {
			os.Remove(backup)
			return "", e
		}
		if e = os.Rename(currentExe, backup); e != nil {
			os.Remove(backup)
			return "", e
		}
		oldForCleanup = backup
	}
	if e = os.Rename(s.temp, target); e != nil {
		if same {
			if restore := os.Rename(oldForCleanup, currentExe); restore != nil {
				return "", fmt.Errorf("업데이트 저장 및 복원 실패: %v; %v", e, restore)
			}
		}
		return "", e
	}
	s.temp = ""
	return oldForCleanup, nil
}
func (c *Client) ApplyClientUpdate(key string) error {
	c.mu.Lock()
	block := c.autoBlockLocked()
	ctx := c.ctx
	c.mu.Unlock()
	if block != "" || key == "" || ctx == nil {
		return errors.New("자동 업데이트를 사용할 수 없습니다")
	}
	s, addr, e := c.pinnedServer()
	if e != nil {
		return e
	}
	current, e := os.Executable()
	if e != nil {
		return e
	}
	dir := filepath.Dir(current)
	stage, e := c.stageVerifiedUpdate(context.Background(), s, addr, dir, current, runtime.GOARCH, clientVersion, key)
	if e != nil {
		return e
	}
	defer stage.close()
	target := filepath.Join(dir, stage.info.Filename)
	c.mu.Lock()
	old, e := stage.installLocked(target, current, true)
	if e == nil {
		cmd := exec.Command(target, "--after-update", strconv.Itoa(os.Getpid()), old, clientVersion)
		e = cmd.Start()
		if e == nil {
			_ = cmd.Process.Release()
		} else if !samePath(old, current) {
			// The only alternate old path is the same-name backup.
			if restore := os.Rename(old, current); restore != nil {
				e = fmt.Errorf("새 버전 실행 및 이전 파일 복원 실패: %v; %v", e, restore)
			}
		}
	}
	c.mu.Unlock()
	if e != nil {
		return e
	}
	c.quit(ctx)
	return nil
}
func (c *Client) DownloadClientUpdateManual(key string) (string, error) {
	s, addr, e := c.pinnedServer()
	if e != nil {
		return "", e
	}
	if testOptions != nil || key == "" || c.ctx == nil {
		return "", errors.New("업데이트 저장을 사용할 수 없습니다")
	}
	j, e := c.beginUpdate(context.Background(), s, addr, key)
	if e != nil {
		return "", e
	}
	info, e := c.fetchUpdateInfo(j.p.ctx, s, addr, runtime.GOARCH, clientVersion)
	if e != nil || !info.Needed || !info.Available {
		j.finish()
		return "", errors.New("다운로드할 새 버전이 없습니다")
	}
	// A native save dialog can remain open for longer than the idle transfer
	// timeout; cancellation/session clear still cancels this job.
	j.p.timer.Stop()
	path, e := wruntime.SaveFileDialog(c.ctx, wruntime.SaveDialogOptions{Title: "새 버전 클라이언트 저장", DefaultFilename: info.Filename, Filters: []wruntime.FileFilter{{DisplayName: "Windows 실행 파일 (*.exe)", Pattern: "*.exe"}}})
	if e != nil || path == "" {
		j.finish()
		return "", e
	}
	current, e := os.Executable()
	if e != nil {
		j.finish()
		return "", e
	}
	stage, e := j.download(info, filepath.Dir(path))
	if e != nil {
		j.finish()
		return "", e
	}
	defer stage.close()
	c.mu.Lock()
	_, e = stage.installLocked(path, current, false)
	c.mu.Unlock()
	if e != nil {
		return "", e
	}
	return filepath.Base(path), nil
}

type updateHandoff struct {
	oldPID                 uint32
	oldExePath, oldVersion string
}

func parseUpdateArgs(args []string) (updateHandoff, bool, bool) {
	if len(args) == 0 || args[0] != "--after-update" {
		return updateHandoff{}, false, true
	}
	if len(args) != 4 || args[1] == "" || args[2] == "" || strings.ContainsRune(args[2], 0) {
		return updateHandoff{}, true, false
	}
	for _, r := range args[1] {
		if r < '0' || r > '9' {
			return updateHandoff{}, true, false
		}
	}
	pid, e := strconv.ParseUint(args[1], 10, 32)
	_, valid := clientupdate.ParseVersion(args[3])
	if e != nil || pid == 0 || !valid {
		return updateHandoff{}, true, false
	}
	return updateHandoff{uint32(pid), args[2], args[3]}, true, true
}

var oldExeName = regexp.MustCompile(`^lantalk-desktop-[a-z0-9._-]+\.exe$`)

// Resolve only parent directories, never the old file itself. Check real
// directory and file identities, not just string prefixes.
func safeOldExe(currentExe, oldExePath string) (string, os.FileInfo, bool) {
	cur, e := filepath.Abs(currentExe)
	old, f := filepath.Abs(oldExePath)
	if e != nil || f != nil || !oldExeName.MatchString(strings.ToLower(filepath.Base(old))) {
		return "", nil, false
	}
	cd, e := filepath.EvalSymlinks(filepath.Dir(cur))
	od, f := filepath.EvalSymlinks(filepath.Dir(old))
	if e != nil || f != nil || !sameDir(cd, od) {
		return "", nil, false
	}
	cur = filepath.Join(cd, filepath.Base(cur))
	old = filepath.Join(od, filepath.Base(old))
	cs, e := os.Lstat(cur)
	st, f := os.Lstat(old)
	if e != nil || f != nil || !regularUpdatePath(cur, cs) || !regularUpdatePath(old, st) || os.SameFile(cs, st) {
		return "", nil, false
	}
	return old, st, true
}
func cleanupOldExe(currentExe, oldExePath string) bool {
	old, st, ok := safeOldExe(currentExe, oldExePath)
	if !ok {
		return false
	}
	for i := 0; i < 3; i++ {
		path, info, ok := safeOldExe(currentExe, old)
		if !ok || !os.SameFile(st, info) {
			return false
		}
		if e := os.Remove(path); e == nil {
			return true
		}
		if i < 2 {
			time.Sleep(150 * time.Millisecond)
		}
	}
	return false
}
func waitOldProcess(pid uint32) bool {
	if pid == uint32(os.Getpid()) {
		return false
	}
	h, e := windows.OpenProcess(windows.SYNCHRONIZE, false, pid)
	if e != nil {
		return errors.Is(e, windows.ERROR_INVALID_PARAMETER)
	} // already terminated
	defer windows.CloseHandle(h)
	result, e := windows.WaitForSingleObject(h, 10000)
	return e == nil && result == windows.WAIT_OBJECT_0
}
func handleUpdateHandoff(h updateHandoff, currentExe string) {
	if testOptions != nil {
		return
	}
	order, ok := compareVersions(clientVersion, h.oldVersion)
	if !ok || order <= 0 || !waitOldProcess(h.oldPID) {
		return
	}
	old, _, safe := safeOldExe(currentExe, h.oldExePath)
	if !safe {
		return
	}
	// In addition to sibling/regular-file guards, require both actual
	// executable versions to agree with this strictly forward handoff.
	ca, cv, e := clientupdate.InspectPath(currentExe)
	oa, ov, f := clientupdate.InspectPath(old)
	if e != nil || f != nil || ca != runtime.GOARCH || oa != ca || cv != clientVersion || ov != h.oldVersion {
		return
	}
	// Refresh before deletion (raw shortcut targets can be read afterwards as
	// well, but no need to depend on Windows resolving missing targets).
	refreshShortcuts(old, currentExe)
	cleanupOldExe(currentExe, old)
}
