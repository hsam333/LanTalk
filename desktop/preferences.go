package main

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/wailsapp/wails/v2/pkg/runtime"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"
)

type Preferences struct {
	Close   string
	Startup bool
	Warning string
}
type preferences struct {
	mu       sync.Mutex
	current  Preferences
	quitting atomic.Bool
	register func(bool) error
}

func (c *Client) prefPath() string { return filepath.Join(filepath.Dir(c.dir), "preferences.json") }
func (c *Client) initPrefs(register func(bool) error) {
	c.prefs.register = register
	v := Preferences{Close: "minimize_to_tray", Startup: true}
	if b, e := os.ReadFile(c.prefPath()); e == nil {
		var saved Preferences
		if json.Unmarshal(b, &saved) == nil && (saved.Close == "quit" || saved.Close == "minimize_to_tray") {
			v = saved
		}
	}
	if register != nil && register(v.Startup) != nil {
		v.Warning = "시작 프로그램 설정을 적용하지 못했습니다."
	}
	c.prefs.current = v
}
func (c *Client) Preferences() Preferences {
	c.prefs.mu.Lock()
	defer c.prefs.mu.Unlock()
	return c.prefs.current
}
func (c *Client) SetPreferences(closeMode string, start bool) error {
	if c.popout != "" {
		return errors.New("기본 창에서 설정하세요")
	}
	if closeMode != "quit" && closeMode != "minimize_to_tray" {
		return errors.New("창 닫기 동작 오류")
	}
	c.prefs.mu.Lock()
	defer c.prefs.mu.Unlock()
	v := Preferences{Close: closeMode, Startup: start}
	if err := os.MkdirAll(filepath.Dir(c.prefPath()), 0700); err != nil {
		return err
	}
	data, _ := json.Marshal(v)
	tmp := c.prefPath() + ".tmp"
	if err := os.WriteFile(tmp, data, 0600); err != nil {
		return err
	}
	defer os.Remove(tmp)
	if c.prefs.register != nil {
		if err := c.prefs.register(start); err != nil {
			return err
		}
	}
	if err := os.Rename(tmp, c.prefPath()); err != nil {
		if c.prefs.register != nil {
			_ = c.prefs.register(c.prefs.current.Startup)
		}
		return err
	}
	c.prefs.current = v
	return nil
}

const quitTransferTimeout = 2 * time.Second

func (c *Client) promptQuit(ctx context.Context, count int) {
	if c.quitPrompt != nil {
		c.quitPrompt(ctx, count)
		return
	}
	if ctx != nil {
		restoreInstance(ctx, instanceName(""))
		runtime.EventsEmit(ctx, "lm:confirm-quit", count)
	}
}

func (c *Client) beforeClose(ctx context.Context) bool {
	if c.prefs.quitting.Load() {
		c.cancelAndWaitTransfers(quitTransferTimeout)
		return false
	}
	if c.tray.ready.Load() && c.Preferences().Close == "minimize_to_tray" {
		if ctx != nil {
			runtime.WindowHide(ctx)
		}
		return true
	}
	c.mu.Lock()
	n := c.activeTransfersLocked()
	if n == 0 {
		c.prefs.quitting.Store(true)
	}
	c.mu.Unlock()
	if n > 0 {
		c.promptQuit(ctx, n)
		return true
	}
	return false
}

func (c *Client) requestQuit(ctx context.Context) {
	c.mu.Lock()
	if c.prefs.quitting.Load() {
		c.mu.Unlock()
		return
	}
	n := c.activeTransfersLocked()
	if n == 0 {
		c.prefs.quitting.Store(true)
	}
	c.mu.Unlock()
	if n > 0 {
		c.promptQuit(ctx, n)
		return
	}
	c.quit(ctx)
}

// ConfirmQuit is intentionally limited to the main window.
func (c *Client) ConfirmQuit() {
	if c.popout != "" {
		return
	}
	c.prefs.quitting.Store(true)
	c.cancelAndWaitTransfers(quitTransferTimeout)
	c.quit(c.ctx)
}
func (c *Client) quit(ctx context.Context) {
	c.prefs.quitting.Store(true)
	if ctx != nil {
		runtime.Quit(ctx)
	}
}
