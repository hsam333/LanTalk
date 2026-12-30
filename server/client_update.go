package main

import (
	"crypto/sha256"
	"fmt"
	"io"
	"localmessenger/internal/clientupdate"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/sys/windows"
)

type clientPatch struct {
	path, arch, version, sha string
	st                       os.FileInfo
}

func inspectClientPE(path string) (string, string, error) { return clientupdate.InspectPath(path) }

func (a *app) clientUpdateDirs() []string {
	if a.updateDirs != nil {
		return a.updateDirs
	}
	var out []string
	if exe, e := os.Executable(); e == nil {
		out = append(out, filepath.Dir(exe))
	}
	if a.dir != "" {
		dir := filepath.Join(a.dir, "updates")
		out = append(out, dir, filepath.Join(dir, "amd64"), filepath.Join(dir, "arm64"))
	}
	return out
}
func updateSame(a, b os.FileInfo) bool {
	return a != nil && b != nil && a.Mode().IsRegular() && b.Mode().IsRegular() && os.SameFile(a, b) && a.Size() == b.Size() && a.ModTime().Equal(b.ModTime())
}
func updateStatOK(st os.FileInfo) bool {
	return st != nil && st.Mode().IsRegular() && st.Size() >= clientupdate.MinSize && st.Size() <= clientupdate.MaxSize
}

// Windows share-read only: refuse reparse points and prevent a writer/rename
// from changing the file between verification and serving the response.
func openClientPatch(path string, expected os.FileInfo) (*os.File, error) {
	if !updateStatOK(expected) {
		return nil, fmt.Errorf("invalid patch file")
	}
	p, e := windows.UTF16PtrFromString(path)
	if e != nil {
		return nil, e
	}
	h, e := windows.CreateFile(p, windows.GENERIC_READ, windows.FILE_SHARE_READ, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_OPEN_REPARSE_POINT, nilHandle())
	if e != nil {
		return nil, e
	}
	f := os.NewFile(uintptr(h), path)
	if f == nil {
		windows.CloseHandle(h)
		return nil, fmt.Errorf("invalid patch handle")
	}
	var info windows.ByHandleFileInformation
	e = windows.GetFileInformationByHandle(h, &info)
	st, se := f.Stat()
	actual, le := os.Lstat(path)
	if e != nil || se != nil || le != nil || info.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 || !updateSame(expected, st) || !updateSame(st, actual) {
		f.Close()
		return nil, fmt.Errorf("patch file changed")
	}
	return f, nil
}
func nilHandle() windows.Handle { return 0 }
func readClientPatch(f *os.File, path string, st os.FileInfo) (clientPatch, error) {
	p := clientPatch{path: path, st: st}
	arch, v, e := clientupdate.Inspect(f, st.Size())
	if e != nil {
		return p, e
	}
	if v != appVersion {
		return p, fmt.Errorf("patch version mismatch")
	}
	h := sha256.New()
	if _, e = f.Seek(0, io.SeekStart); e != nil {
		return p, e
	}
	n, e := io.Copy(h, io.LimitReader(f, clientupdate.MaxSize+1))
	if e != nil || n != st.Size() {
		return p, fmt.Errorf("patch read failed")
	}
	if _, e = f.Seek(0, io.SeekStart); e != nil {
		return p, e
	}
	p.arch, p.version, p.sha = arch, v, fmt.Sprintf("%x", h.Sum(nil))
	return p, nil
}

// Scan in the documented directory priority and lexical order within each
// directory. Keep invalid results by file identity/stat as well, so malformed
// candidates do not trigger expensive parsing on every manifest poll.
func (a *app) clientPatches() map[string]clientPatch {
	a.updateMu.Lock()
	defer a.updateMu.Unlock()
	out := map[string]clientPatch{}
	cache := map[string]clientPatch{}
	for _, dir := range a.clientUpdateDirs() {
		items, e := os.ReadDir(dir)
		if e != nil {
			continue
		}
		for _, item := range items {
			name := strings.ToLower(item.Name())
			if !strings.HasPrefix(name, "lantalk-desktop-v"+appVersion) || !strings.HasSuffix(name, ".exe") {
				continue
			}
			path := filepath.Join(dir, item.Name())
			st, e := os.Lstat(path)
			if e != nil || !updateStatOK(st) {
				continue
			}
			p, ok := a.updateCache[path]
			if !ok || !updateSame(p.st, st) {
				f, e := openClientPatch(path, st)
				if e != nil {
					continue
				} // transient share/rename failure; retry next scan
				p, e = readClientPatch(f, path, st)
				f.Close()
				if e != nil {
					p = clientPatch{path: path, st: st}
				}
			}
			cache[path] = p
			if p.arch != "" && out[p.arch].arch == "" {
				out[p.arch] = p
			}
		}
		if len(out) == 2 {
			break
		}
	}
	a.updateCache = cache
	return out
}
func (a *app) clientPatchStatus() string {
	patches := a.clientPatches()
	var arches []string
	for _, arch := range []string{"amd64", "arm64"} {
		if patches[arch].arch != "" {
			arches = append(arches, arch)
		}
	}
	if len(arches) == 0 {
		return ""
	}
	return strings.Join(arches, ", ")
}
func (a *app) clientUpdate(w http.ResponseWriter, r *http.Request, binary bool) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	q := r.URL.Query()
	arch := q.Get("arch")
	if len(q["arch"]) != 1 || (arch != "amd64" && arch != "arm64") {
		reject(w, 400, "지원하지 않는 아키텍처입니다")
		return
	}
	patch := a.clientPatches()[arch]
	if !binary {
		m := M{"available": patch.arch != "", "server_version": appVersion, "arch": arch}
		if patch.arch != "" {
			m["version"], m["filename"], m["size"], m["sha256"] = patch.version, clientupdate.Filename(patch.version), patch.st.Size(), patch.sha
		}
		reply(w, 200, m)
		return
	}
	if patch.arch == "" {
		reject(w, 404, "클라이언트 패치 파일이 없습니다")
		return
	}
	f, e := openClientPatch(patch.path, patch.st)
	if e != nil {
		reject(w, 404, "클라이언트 패치 파일이 없습니다")
		return
	}
	defer f.Close()
	// Even a same-size/same-timestamp alteration must not be served with
	// stale metadata. Reinspect/hash the exact locked handle before download.
	current, e := readClientPatch(f, patch.path, patch.st)
	if e != nil || current.sha != patch.sha || current.arch != arch {
		a.updateMu.Lock()
		delete(a.updateCache, patch.path)
		a.updateMu.Unlock()
		reject(w, 404, "클라이언트 패치 파일이 없습니다")
		return
	}
	w, r.Body = idleIO(w, r.Body, time.Minute)
	w.Header().Set("Content-Type", "application/octet-stream")
	name := clientupdate.Filename(patch.version)
	w.Header().Set("Content-Disposition", `attachment; filename="`+name+`"`)
	w.Header().Set("X-LanTalk-SHA256", patch.sha)
	w.Header().Set("X-LanTalk-Version", patch.version)
	http.ServeContent(w, r, name, patch.st.ModTime(), f)
}
