package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"time"
)

var channelPattern = regexp.MustCompile("^[A-Z2-7]{1,64}$")

type windowSession struct{ Address, Fingerprint, Token, Title string }

// Lowercase cannot collide with a base32 channel ID.
const wikiPopout = "wiki"
const calendarPopout = "calendar"
const toolboxPopout = "toolbox"
const whiteboardPopout = "whiteboard"
const workhubPopout = "workhub"
const reconcilePopout = "reconcile"
const diagramPopout = "diagram"

func isToolPopout(id string) bool {
	switch id {
	case wikiPopout, calendarPopout, toolboxPopout, whiteboardPopout, workhubPopout, reconcilePopout, diagramPopout:
		return true
	}
	return false
}

var popoutTimeout = 12 * time.Second

const popoutFailed = "새 창을 열 수 없습니다"
const popoutMismatch = "서버 지문 불일치"
const popoutInvalid = "잘못된 새 창 요청입니다"

func safePopoutError(err error) string {
	if err != nil {
		switch err.Error() {
		case popoutMismatch, popoutInvalid:
			return err.Error()
		}
	}
	return popoutFailed
}

// Only fixed messages cross the process boundary, even if a child emits an
// arbitrary error. Require a complete bounded line, not an EOF fragment.
func readPopoutStatus(r io.Reader) error {
	line, err := bufio.NewReader(io.LimitReader(r, 513)).ReadString('\n')
	if err != nil || len(line) > 512 {
		return errors.New(popoutFailed)
	}
	switch strings.TrimSuffix(strings.TrimSuffix(line, "\n"), "\r") {
	case "ok", "restored":
		return nil
	default:
		for _, msg := range []string{popoutMismatch, popoutInvalid, popoutFailed} {
			if line == "err:"+msg+"\n" || line == "err:"+msg+"\r\n" {
				return errors.New(msg)
			}
		}
		return errors.New(popoutFailed)
	}
}

func launchPopout(cmd *exec.Cmd, data []byte) error {
	defer clear(data)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return errors.New(popoutFailed)
	}
	defer stdin.Close()
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return errors.New(popoutFailed)
	}
	defer stdout.Close()
	if err = cmd.Start(); err != nil {
		return errors.New(popoutFailed)
	}
	written := make(chan struct{})
	go func() {
		defer close(written)
		_, _ = stdin.Write(data) // restored child can exit before reading
		_ = stdin.Close()
	}()
	status := make(chan error, 1)
	go func() { status <- readPopoutStatus(stdout) }()
	timer := time.NewTimer(popoutTimeout)
	defer timer.Stop()
	select {
	case err = <-status:
	case <-timer.C:
		err = errors.New("새 창 응답 시간이 초과되었습니다")
		_ = cmd.Process.Kill()
	}
	_ = stdin.Close()
	_ = stdout.Close()
	<-written
	go func() { _ = cmd.Wait() }()
	return err
}

func windowTarget(args []string) (string, bool) {
	if len(args) == 0 || args[0] != "--popout" {
		return "", true
	}
	if len(args) == 2 {
		if tool, ok := strings.CutPrefix(args[1], "--"); ok && isToolPopout(tool) {
			return tool, true
		}
	}
	if len(args) == 3 && args[1] == "--channel" && channelPattern.MatchString(args[2]) {
		return args[2], true
	}
	return "", false
}

func (c *Client) PopoutMode() string {
	if c.popout == "" || isToolPopout(c.popout) {
		return c.popout
	}
	return "channel"
}

func (c *Client) PopoutChannel() string {
	if c.PopoutMode() != "channel" {
		return ""
	}
	return c.popout
}

func (c *Client) windowSession(title string) ([]byte, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.popout == "" && c.http != nil && c.csrf != "" && len(title) <= 512 && !strings.ContainsRune(title, 0) {
		for _, cookie := range c.http.Jar.Cookies(&url.URL{Scheme: "https", Host: c.addr, Path: "/"}) {
			if cookie.Name == "__Host-lm" {
				return json.Marshal(windowSession{"https://" + c.addr, c.fingerprint, cookie.Value, title})
			}
		}
	}
	return nil, errors.New("새 창을 열 수 없습니다")
}

func (c *Client) OpenChannelWindow(channelID, title string) error {
	if !channelPattern.MatchString(channelID) {
		return errors.New("잘못된 채널입니다")
	}
	return c.openWindow(title, "--popout", "--channel", channelID)
}

func (c *Client) OpenWikiWindow() error {
	return c.openWindow("공용 위키", "--popout", "--wiki")
}

func (c *Client) OpenCalendarWindow() error {
	return c.openWindow("팀 일정", "--popout", "--calendar")
}

func (c *Client) OpenToolboxWindow() error {
	return c.openWindow("미니 툴박스", "--popout", "--toolbox")
}

func (c *Client) OpenWhiteboardWindow() error {
	return c.openWindow("화이트보드", "--popout", "--whiteboard")
}

func (c *Client) OpenWorkhubWindow() error {
	return c.openWindow("업무 허브", "--popout", "--"+workhubPopout)
}

func (c *Client) OpenReconcileWindow() error {
	return c.openWindow("CSV 대사기", "--popout", "--"+reconcilePopout)
}

func (c *Client) OpenDiagramWindow() error {
	return c.openWindow("다이어그램", "--popout", "--"+diagramPopout)
}

func (c *Client) openWindow(title string, args ...string) error {
	data, e := c.windowSession(title)
	if e != nil {
		return e
	}
	exe, e := os.Executable()
	if e != nil {
		clear(data)
		return errors.New(popoutFailed)
	}
	cmd := exec.Command(exe, args...)
	// Only the child receives the pipe. No command-line, environment or disk token.
	return launchPopout(cmd, data)
}

func (c *Client) receiveWindow(id string, r io.Reader) (string, error) {
	var s windowSession
	if !isToolPopout(id) && !channelPattern.MatchString(id) {
		return "", errors.New(popoutInvalid)
	}
	if json.NewDecoder(io.LimitReader(r, 8192)).Decode(&s) != nil || s.Token == "" || len(s.Title) > 512 || strings.ContainsRune(s.Title, 0) {
		return "", errors.New(popoutInvalid)
	}
	c.popout = id
	pin, e := c.Probe(s.Address)
	if e != nil || !pin.Trusted || pin.Fingerprint != s.Fingerprint {
		return "", errors.New(popoutMismatch)
	}
	c.http.Jar.SetCookies(&url.URL{Scheme: "https", Host: c.addr, Path: "/"}, []*http.Cookie{{Name: "__Host-lm", Value: s.Token, Path: "/", Secure: true, HttpOnly: true}})
	// auth/me in the embedded client obtains the CSRF token for this session.
	return s.Title, nil
}
