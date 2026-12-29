package main

import (
	"context"
	wailsruntime "github.com/wailsapp/wails/v2/pkg/runtime"
	"golang.org/x/sys/windows"
	"runtime"
	"sync"
	"sync/atomic"
	"unsafe"
)

// A dedicated message loop owns the Shell icon. Only opaque event IDs cross
// threads. Conversation names, authors and messages stay inside the app.
const (
	trayCallback = 0x8001
	trayAlert    = 0x8002
	trayStop     = 0x8003
	trayExit     = 0x8004
	traySchedule = 0x8005
	balloonClick = 0x405
)

type notifyData struct {
	Size                uint32
	Window              uintptr
	ID, Flags, Callback uint32
	Icon                uintptr
	Tip                 [128]uint16
	State, Mask         uint32
	Info                [256]uint16
	Timeout             uint32
	Title               [64]uint16
	InfoFlags           uint32
	GUID                windows.GUID
	BalloonIcon         uintptr
}
type trayMessage struct {
	Window  uintptr
	ID      uint32
	W, L    uintptr
	Time    uint32
	X, Y    int32
	Private uint32
}

var user32 = windows.NewLazySystemDLL("user32.dll")
var shellIcon = windows.NewLazySystemDLL("shell32.dll").NewProc("Shell_NotifyIconW")
var postMessage = user32.NewProc("PostMessageW")

func appIcon() uintptr {
	module, _, _ := windows.NewLazySystemDLL("kernel32.dll").NewProc("GetModuleHandleW").Call(0)
	if module == 0 {
		return 0
	}
	// LR_SHARED keeps ownership with Windows. Group 3 is also used by Wails.
	icon, _, _ := user32.NewProc("LoadImageW").Call(module, 3, 1, 0, 0, 0x8040)
	return icon
}

type systemTray struct {
	hwnd   atomic.Uintptr
	ready  atomic.Bool
	mu     sync.Mutex
	next   uintptr
	queued map[uintptr]notificationTarget
	target notificationTarget
}

func (t *systemTray) post(id uintptr) bool {
	h := t.hwnd.Load()
	if h == 0 {
		return false
	}
	ok, _, _ := postMessage.Call(h, id, 0, 0)
	return ok != 0
}

type notificationTarget struct{ kind, id string }

func (t *systemTray) clearTarget() {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.target = notificationTarget{}
	clear(t.queued)
}
func (t *systemTray) postTarget(message uintptr, target notificationTarget) {
	t.mu.Lock()
	defer t.mu.Unlock()
	h := t.hwnd.Load()
	if h == 0 {
		return
	}
	if t.queued == nil {
		t.queued = make(map[uintptr]notificationTarget)
	}
	if len(t.queued) >= 128 {
		return
	}
	t.next++
	t.queued[t.next] = target
	if ok, _, _ := postMessage.Call(h, message, t.next, 0); ok == 0 {
		delete(t.queued, t.next)
	}
}
func (t *systemTray) takeTarget(click uintptr) notificationTarget {
	t.mu.Lock()
	defer t.mu.Unlock()
	if click != balloonClick {
		return notificationTarget{}
	}
	target := t.target
	t.target = notificationTarget{}
	return target
}
func channelTarget(id string) notificationTarget {
	if chanID.MatchString(id) {
		return notificationTarget{"channel", id}
	}
	return notificationTarget{}
}
func (c *Client) NotifySchedule() {
	c.tray.postTarget(traySchedule, notificationTarget{kind: "schedule"})
}
func (c *Client) Notify() { c.tray.postTarget(trayAlert, notificationTarget{}) }
func (c *Client) NotifyChannel(channelID string) {
	c.tray.postTarget(trayAlert, channelTarget(channelID))
}
func (c *Client) MinimizeToTray() bool {
	if !c.tray.ready.Load() {
		return false
	}
	wailsruntime.WindowHide(c.ctx)
	return true
}
func (t *systemTray) run(ctx context.Context, quit func(context.Context)) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	ptr := func(s string) *uint16 { p, _ := windows.UTF16PtrFromString(s); return p }
	h, _, _ := user32.NewProc("CreateWindowExW").Call(0, uintptr(unsafe.Pointer(ptr("STATIC"))), 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)
	if h == 0 {
		return
	}
	defer user32.NewProc("DestroyWindow").Call(h)
	registered, _, _ := user32.NewProc("RegisterWindowMessageW").Call(uintptr(unsafe.Pointer(ptr("TaskbarCreated"))))
	icon := appIcon()
	if icon == 0 {
		icon, _, _ = user32.NewProc("LoadIconW").Call(0, 32512)
	}
	data := notifyData{Window: h, ID: 1, Callback: trayCallback, Icon: icon, InfoFlags: 1 | 0x10}
	data.Size = uint32(unsafe.Sizeof(data))
	copy(data.Tip[:], windows.StringToUTF16("랜톡 · 클릭하여 열기"))
	copy(data.Title[:], windows.StringToUTF16("랜톡"))

	shell := func(op uintptr, flags uint32) bool {
		data.Flags = flags
		ok, _, _ := shellIcon.Call(op, uintptr(unsafe.Pointer(&data)))
		return ok != 0
	}
	restore := func() { restoreInstance(ctx, instanceName("")) }
	add := func() {
		ok := shell(0, 7)
		t.ready.Store(ok)
		if !ok {
			go restore()
		}
	}
	var original uintptr
	call := user32.NewProc("CallWindowProcW")
	proc := windows.NewCallback(func(window, msg, w, l uintptr) uintptr {
		switch msg {
		case trayCallback:
			if l == 0x205 {
				menu, _, _ := user32.NewProc("CreatePopupMenu").Call()
				if menu == 0 {
					return 0
				}
				defer user32.NewProc("DestroyMenu").Call(menu)
				for i, text := range []string{"랜톡 열기", "완전히 종료"} {
					user32.NewProc("AppendMenuW").Call(menu, 0, uintptr(i+1), uintptr(unsafe.Pointer(ptr(text))))
				}
				var pos struct{ X, Y int32 }
				user32.NewProc("GetCursorPos").Call(uintptr(unsafe.Pointer(&pos)))
				user32.NewProc("SetForegroundWindow").Call(h)
				command, _, _ := user32.NewProc("TrackPopupMenu").Call(menu, 0x102, uintptr(pos.X), uintptr(pos.Y), 0, h, 0)
				postMessage.Call(h, 0, 0, 0)
				if command == 1 {
					go restore()
				} else if command == 2 {
					postMessage.Call(h, trayExit, 0, 0)
				}
			} else if l == 0x202 || l == balloonClick {
				target := t.takeTarget(l)
				go func() {
					restore()
					switch target.kind {
					case "channel":
						wailsruntime.EventsEmit(ctx, "lm:open-channel", target.id)
					case "schedule":
						wailsruntime.EventsEmit(ctx, "lm:open-calendar")
					}
				}()
			}
			return 0
		case trayAlert, traySchedule:
			text := "새 메시지가 있습니다."
			if msg == traySchedule {
				text = "곧 시작하는 일정이 있습니다."
			}
			t.mu.Lock()
			target, exists := t.queued[w]
			delete(t.queued, w)
			if exists {
				clear(data.Info[:])
				copy(data.Info[:], windows.StringToUTF16(text))
				if shell(1, 16) {
					t.target = target
				}
			}
			t.mu.Unlock()
			return 0
		case trayExit:
			go quit(ctx)
			return 0
		case trayStop:
			user32.NewProc("PostQuitMessage").Call(0)
			return 0
		}
		if registered != 0 && msg == registered {
			add()
			return 0
		}
		result, _, _ := call.Call(original, window, msg, w, l)
		return result
	})
	subclass := user32.NewProc("SetWindowLongPtrW")
	original, _, _ = subclass.Call(h, ^uintptr(3), proc)
	if original == 0 {
		return
	}
	defer subclass.Call(h, ^uintptr(3), original)
	t.hwnd.Store(h)
	add()
	defer func() { t.hwnd.Store(0); t.ready.Store(false); t.clearTarget(); shell(2, 0) }()
	get, dispatch := user32.NewProc("GetMessageW"), user32.NewProc("DispatchMessageW")
	var m trayMessage
	for {
		ok, _, _ := get.Call(uintptr(unsafe.Pointer(&m)), 0, 0, 0)
		if int32(ok) <= 0 {
			return
		}
		dispatch.Call(uintptr(unsafe.Pointer(&m)))
	}
}
