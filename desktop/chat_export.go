package main

import (
	"errors"
	"path/filepath"
	"strconv"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

var chatExportFilters = map[string]string{"txt": "텍스트 파일 (*.txt)", "html": "HTML 문서 (*.html)"}

func validChatExport(cid, format string, fromMs, toMs int64, key string) bool {
	return chanID.MatchString(cid) && chatExportFilters[format] != "" && key != "" && len(key) <= 1024 && fromMs >= 0 && toMs >= 0 && (toMs == 0 || fromMs <= toMs)
}

func (c *Client) ExportChat(cid, format string, fromMs, toMs int64, defaultName, key string) (string, error) {
	if !validChatExport(cid, format, fromMs, toMs, key) {
		return "", errors.New("내보내기 요청 오류")
	}
	t, err := c.transfer()
	if err != nil {
		return "", err
	}
	path, err := runtime.SaveFileDialog(c.ctx, runtime.SaveDialogOptions{
		Title: "대화 기록 내보내기", DefaultFilename: wikiSaveName(defaultName, format),
		Filters: []runtime.FileFilter{{DisplayName: chatExportFilters[format], Pattern: "*." + format}},
	})
	if err != nil || path == "" {
		return "", err
	}
	if err = c.exportChatToPath(t, cid, format, fromMs, toMs, path, key); err != nil {
		return "", err
	}
	return filepath.Base(path), nil
}

func (c *Client) exportChatToPath(t transfer, cid, format string, fromMs, toMs int64, path, key string) error {
	if path == "" || !validChatExport(cid, format, fromMs, toMs, key) {
		return errors.New("내보내기 요청 오류")
	}
	endpoint := "channels/" + cid + "/export?format=" + format
	if fromMs > 0 {
		endpoint += "&from_ms=" + strconv.FormatInt(fromMs, 10)
	}
	if toMs > 0 {
		endpoint += "&to_ms=" + strconv.FormatInt(toMs, 10)
	}
	return c.exportToPath(t, endpoint, path, key, ".lm-chat-export-*", 64<<20)
}
