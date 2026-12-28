package main

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"strings"
)

var channelPattern = regexp.MustCompile("^[A-Z2-7]{1,64}$")

type windowSession struct{ Address, Fingerprint, Token, Title string }

// Lowercase cannot collide with a base32 channel ID.
const wikiPopout = "wiki"
const calendarPopout = "calendar"

func windowTarget(args []string) (string, bool) {
	if len(args) == 0 || args[0] != "--popout" {
		return "", true
	}
	switch {
	case len(args) == 2 && args[1] == "--wiki":
		return wikiPopout, true
	case len(args) == 2 && args[1] == "--calendar":
		return calendarPopout, true
	case len(args) == 3 && args[1] == "--channel" && channelPattern.MatchString(args[2]):
		return args[2], true
	}
	return "", false
}

func (c *Client) PopoutMode() string {
	switch c.popout {
	case "", wikiPopout, calendarPopout:
		return c.popout
	default:
		return "channel"
	}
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

func (c *Client) openWindow(title string, args ...string) error {
	data, e := c.windowSession(title)
	if e != nil {
		return e
	}
	exe, e := os.Executable()
	if e != nil {
		return e
	}
	cmd := exec.Command(exe, args...)
	// Only the child receives the pipe. No command-line, environment or disk token.
	defer clear(data)
	pipe, e := cmd.StdinPipe()
	if e != nil {
		return e
	}
	defer pipe.Close()
	if e = cmd.Start(); e != nil {
		return e
	}
	go func() { _ = cmd.Wait() }()
	_, e = pipe.Write(data)
	return e
}

func (c *Client) receiveWindow(id string, r io.Reader) (string, error) {
	var s windowSession
	if (id != wikiPopout && id != calendarPopout && !channelPattern.MatchString(id)) || json.NewDecoder(io.LimitReader(r, 8192)).Decode(&s) != nil || s.Token == "" || len(s.Title) > 512 || strings.ContainsRune(s.Title, 0) {
		return "", errors.New("잘못된 새 창 요청입니다")
	}
	c.popout = id
	pin, e := c.Probe(s.Address)
	if e != nil || !pin.Trusted || pin.Fingerprint != s.Fingerprint {
		return "", errors.New("서버 지문 불일치")
	}
	c.http.Jar.SetCookies(&url.URL{Scheme: "https", Host: c.addr, Path: "/"}, []*http.Cookie{{Name: "__Host-lm", Value: s.Token, Path: "/", Secure: true, HttpOnly: true}})
	// auth/me in the embedded client obtains the CSRF token for this session.
	return s.Title, nil
}
