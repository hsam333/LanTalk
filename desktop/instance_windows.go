package main

import (
	"context"
	"os"
	"sync"
	"unsafe"

	"github.com/wailsapp/wails/v2/pkg/runtime"
	"golang.org/x/sys/windows"
)

func instanceName(target string) string {
	// The smoketest build installs testOptions during package initialization.
	if testOptions != nil || os.Getenv("LM_INSTANCE_LOCK") == "off" {
		return ""
	}
	switch target {
	case "":
		return "LanTalk-Desktop-Main-v1"
	case wikiPopout:
		return "LanTalk-Desktop-Wiki-v1"
	case calendarPopout:
		return "LanTalk-Desktop-Calendar-v1"
	case toolboxPopout:
		return "LanTalk-Desktop-Toolbox-v1"
	case whiteboardPopout:
		return "LanTalk-Desktop-Whiteboard-v1"
	case workhubPopout:
		return "LanTalk-Desktop-Workhub-v1"
	case diagramPopout:
		return "LanTalk-Desktop-Diagram-v1"
	case reconcilePopout:
		return "LanTalk-Desktop-Reconcile-v1"
	default:
		return ""
	}
}

var (
	instanceUser32 = windows.NewLazySystemDLL("user32.dll")
	instanceFind   = instanceUser32.NewProc("FindWindowW")
	instanceAllow  = instanceUser32.NewProc("AllowSetForegroundWindow")
	instanceFocus  = instanceUser32.NewProc("SetForegroundWindow")
)

func instanceWindow(class string) windows.HWND {
	name, _ := windows.UTF16PtrFromString(class)
	hwnd, _, _ := instanceFind.Call(uintptr(unsafe.Pointer(name)), 0)
	return windows.HWND(hwnd)
}

func restoreInstance(ctx context.Context, class string) {
	runtime.WindowShow(ctx)
	runtime.WindowUnminimise(ctx)
	hwnd := instanceWindow(class)
	var pid uint32
	windows.GetWindowThreadProcessId(hwnd, &pid)
	if pid == uint32(os.Getpid()) {
		instanceFocus.Call(uintptr(hwnd))
	}
}

type instanceLock struct {
	mutex, event windows.Handle
	once         sync.Once
	done         chan struct{}
	stopped      chan struct{}
}

// Create the auto-reset event first. A second launch while WebView2 is still
// starting leaves a pending restore for the first window's DOM-ready callback.
func claimInstance(id string) (*instanceLock, error) {
	name, err := windows.UTF16PtrFromString(id)
	if err != nil {
		return nil, err
	}
	notify, err := windows.UTF16PtrFromString(id + "-restore")
	if err != nil {
		return nil, err
	}
	event, err := windows.CreateEvent(nil, 0, 0, notify)
	if err != nil && err != windows.ERROR_ALREADY_EXISTS {
		return nil, err
	}
	mutex, err := windows.CreateMutex(nil, false, name)
	if err == nil {
		return &instanceLock{mutex: mutex, event: event, done: make(chan struct{}), stopped: make(chan struct{})}, nil
	}
	defer windows.CloseHandle(event)
	if err != windows.ERROR_ALREADY_EXISTS {
		return nil, err
	}
	defer windows.CloseHandle(mutex)
	var pid uint32
	if hwnd := instanceWindow(id); hwnd != 0 {
		windows.GetWindowThreadProcessId(hwnd, &pid)
		if pid != 0 {
			instanceAllow.Call(uintptr(pid))
		}
	}
	return nil, windows.SetEvent(event)
}

func (l *instanceLock) listen(restore func()) {
	l.once.Do(func() {
		go func() {
			defer close(l.stopped)
			for {
				if _, err := windows.WaitForSingleObject(l.event, windows.INFINITE); err != nil {
					return
				}
				select {
				case <-l.done:
					return
				default:
					restore()
				}
			}
		}()
	})
}

func (l *instanceLock) close() {
	close(l.done)
	l.once.Do(func() { close(l.stopped) })
	windows.SetEvent(l.event)
	<-l.stopped
	windows.CloseHandle(l.event)
	windows.CloseHandle(l.mutex)
}
