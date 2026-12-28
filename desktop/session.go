package main

import (
	"errors"
	"golang.org/x/sys/windows"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"os"
	"unsafe"
)

func protect(data, context []byte, encrypt bool) ([]byte, error) {
	if len(data) == 0 || len(context) == 0 || len(data) > 32768 {
		return nil, errors.New("세션 데이터 오류")
	}
	input := windows.DataBlob{Size: uint32(len(data)), Data: &data[0]}
	salt := windows.DataBlob{Size: uint32(len(context)), Data: &context[0]}
	var output windows.DataBlob
	var e error
	if encrypt {
		e = windows.CryptProtectData(&input, nil, &salt, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &output)
	} else {
		e = windows.CryptUnprotectData(&input, nil, &salt, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &output)
	}
	if e != nil {
		return nil, e
	}
	defer windows.LocalFree(windows.Handle(unsafe.Pointer(output.Data)))
	buf := unsafe.Slice(output.Data, int(output.Size))
	defer clear(buf)
	return append([]byte(nil), buf...), nil
}
func (c *Client) context() []byte {
	return []byte("local-messenger/v1/" + c.addr + "/" + c.fingerprint)
}
func (c *Client) sessionFile() string { return c.filename() + ".dpapi" }
func (c *Client) purge() {
	c.clearChunks()
	c.csrf = ""
	if c.http != nil {
		fresh := *c.http
		fresh.Jar, _ = cookiejar.New(nil)
		c.http = &fresh
	}
	if c.addr != "" && c.popout == "" {
		os.Remove(c.sessionFile())
	}
}
func (c *Client) save(u *url.URL) error {
	if c.popout != "" {
		return errors.New("새 창에서는 세션을 저장할 수 없습니다")
	}
	for _, cookie := range c.http.Jar.Cookies(u) {
		if cookie.Name == "__Host-lm" {
			data, e := protect([]byte(cookie.Value), c.context(), true)
			if e != nil {
				return e
			}
			return os.WriteFile(c.sessionFile(), data, 0600)
		}
	}
	return errors.New("세션 저장 불가")
}
func (c *Client) Resume(address string) (bool, error) {
	if address == "" || c.popout != "" {
		return false, nil
	}
	r, e := c.Probe(address)
	if e != nil {
		return false, e
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if !r.Trusted || c.http == nil || c.addr == "" {
		return false, nil
	}
	data, e := os.ReadFile(c.sessionFile())
	if e != nil {
		return false, nil
	}
	value, e := protect(data, c.context(), false)
	if e != nil {
		c.purge()
		return false, nil
	}
	defer clear(value)
	u := &url.URL{Scheme: "https", Host: c.addr, Path: "/"}
	c.http.Jar.SetCookies(u, []*http.Cookie{{Name: "__Host-lm", Value: string(value), Path: "/", Secure: true, HttpOnly: true}})
	return true, nil
}
