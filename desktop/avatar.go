package main

import (
	"bytes"
	"encoding/base64"
	"errors"
	"io"
	"strconv"
)

func (c *Client) UploadAvatar(data string) error {
	if len(data) > 28000000 {
		return errors.New("20MB 초과")
	}
	b, e := base64.StdEncoding.DecodeString(data)
	if e != nil {
		return e
	}
	t, e := c.transfer()
	if e != nil {
		return e
	}
	resp, e := c.transferRequest(t, "POST", "users/me/avatar", bytes.NewReader(b))
	if e != nil {
		return e
	}
	return resp.Body.Close()
}
func (c *Client) Avatar(id, size string, v int) (string, error) {
	if !channelPattern.MatchString(id) || size != "sm" && size != "lg" || v < 1 {
		return "", errors.New("사진 요청 오류")
	}
	t, e := c.transfer()
	if e != nil {
		return "", e
	}
	resp, e := c.transferRequest(t, "GET", "users/"+id+"/avatar?size="+size+"&v="+strconv.Itoa(v), nil)
	if e != nil {
		return "", e
	}
	defer resp.Body.Close()
	b, e := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	return "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(b), e
}
