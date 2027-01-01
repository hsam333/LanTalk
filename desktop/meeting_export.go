package main

import (
	"errors"
	"path/filepath"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

func (c *Client) ExportMeeting(meetingID, defaultName, key string) (string, error) {
	if !validWikiExport(meetingID, "docx", key) || len(defaultName) > 4096 {
		return "", errors.New("내보내기 요청 오류")
	}
	t, err := c.transfer()
	if err != nil {
		return "", err
	}
	path, err := runtime.SaveFileDialog(c.ctx, runtime.SaveDialogOptions{
		Title: "회의록 내보내기", DefaultFilename: wikiSaveName(defaultName, "docx"),
		Filters: []runtime.FileFilter{{DisplayName: wikiExportFilters["docx"], Pattern: "*.docx"}},
	})
	if err != nil || path == "" {
		return "", err
	}
	if err = c.exportMeetingToPath(t, meetingID, path, key); err != nil {
		return "", err
	}
	return filepath.Base(path), nil
}

func (c *Client) exportMeetingToPath(t transfer, id, path, key string) error {
	if !validWikiExport(id, "docx", key) || path == "" {
		return errors.New("내보내기 요청 오류")
	}
	return c.exportToPath(t, "meetings/"+id+"/export?format=docx", path, key, ".lm-meeting-*", 32<<20)
}
