//go:build production && !smoketest

package main

import (
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	shortcutOle32  = windows.NewLazySystemDLL("ole32.dll")
	shortcutInit   = shortcutOle32.NewProc("CoInitializeEx")
	shortcutUninit = shortcutOle32.NewProc("CoUninitialize")
	shortcutCreate = shortcutOle32.NewProc("CoCreateInstance")
	clsidShellLink = windows.GUID{Data1: 0x00021401, Data4: [8]byte{0xc0, 0, 0, 0, 0, 0, 0, 0x46}}
	iidShellLinkW  = windows.GUID{Data1: 0x000214f9, Data4: [8]byte{0xc0, 0, 0, 0, 0, 0, 0, 0x46}}
	iidPersistFile = windows.GUID{Data1: 0x0000010b, Data4: [8]byte{0xc0, 0, 0, 0, 0, 0, 0, 0x46}}
)

type shortcutCOM struct{ vtable *[21]uintptr }

func comOK(hr uintptr) bool { return int32(hr) >= 0 }

func (o *shortcutCOM) release() { syscall.SyscallN(o.vtable[2], uintptr(unsafe.Pointer(o))) }

func rewriteShortcut(path, oldExe, newExe string) {
	var link *shortcutCOM
	hr, _, _ := shortcutCreate.Call(uintptr(unsafe.Pointer(&clsidShellLink)), 0, 1, uintptr(unsafe.Pointer(&iidShellLinkW)), uintptr(unsafe.Pointer(&link)))
	if !comOK(hr) || link == nil {
		return
	}
	defer link.release()
	var persist *shortcutCOM
	hr, _, _ = syscall.SyscallN(link.vtable[0], uintptr(unsafe.Pointer(link)), uintptr(unsafe.Pointer(&iidPersistFile)), uintptr(unsafe.Pointer(&persist)))
	if !comOK(hr) || persist == nil {
		return
	}
	defer persist.release()
	file, e := windows.UTF16PtrFromString(path)
	if e != nil {
		return
	}
	hr, _, _ = syscall.SyscallN(persist.vtable[5], uintptr(unsafe.Pointer(persist)), uintptr(unsafe.Pointer(file)), 0)
	if !comOK(hr) {
		return
	}
	buf := make([]uint16, 32768)
	// GetPath with SLGP_RAWPATH; do not resolve or execute the shortcut.
	hr, _, _ = syscall.SyscallN(link.vtable[3], uintptr(unsafe.Pointer(link)), uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)), 0, 4)
	if hr != 0 {
		return
	}
	target := windows.UTF16ToString(buf)
	if !filepath.IsAbs(target) || !strings.EqualFold(filepath.Clean(target), filepath.Clean(oldExe)) {
		return
	}
	newPath, e := windows.UTF16PtrFromString(newExe)
	if e != nil {
		return
	}
	hr, _, _ = syscall.SyscallN(link.vtable[20], uintptr(unsafe.Pointer(link)), uintptr(unsafe.Pointer(newPath)))
	if !comOK(hr) {
		return
	}
	// Save in place while retaining the other shortcut properties.
	syscall.SyscallN(persist.vtable[6], uintptr(unsafe.Pointer(persist)), uintptr(unsafe.Pointer(file)), 1)
	runtime.KeepAlive(file)
	runtime.KeepAlive(newPath)
}

func refreshShortcuts(oldExePath, currentExe string) {
	oldExe, e := filepath.Abs(oldExePath)
	newExe, f := filepath.Abs(currentExe)
	if e != nil || f != nil {
		return
	}
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	hr, _, _ := shortcutInit.Call(0, 2)
	if !comOK(hr) {
		return
	}
	defer shortcutUninit.Call()
	var roots []string
	if home := os.Getenv("USERPROFILE"); home != "" {
		roots = append(roots, filepath.Join(home, "Desktop"))
	}
	if app := os.Getenv("APPDATA"); app != "" {
		roots = append(roots, filepath.Join(app, "Microsoft", "Windows", "Start Menu", "Programs"))
	}
	count := 0
	for _, root := range roots {
		if count >= 100 {
			break
		}
		_ = filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
			if count >= 100 {
				return filepath.SkipAll
			}
			if err != nil {
				return nil
			}
			rel, e := filepath.Rel(root, path)
			if e != nil {
				return nil
			}
			p, e := windows.UTF16PtrFromString(path)
			if e != nil {
				return nil
			}
			attr, e := windows.GetFileAttributes(p)
			if e != nil {
				return nil
			}
			if d.IsDir() {
				if attr&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 || rel != "." && len(strings.Split(rel, string(filepath.Separator))) > 2 {
					return filepath.SkipDir
				}
				return nil
			}
			if !strings.EqualFold(filepath.Ext(path), ".lnk") || !d.Type().IsRegular() || attr&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
				return nil
			}
			count++
			rewriteShortcut(path, oldExe, newExe)
			return nil
		})
	}
}
