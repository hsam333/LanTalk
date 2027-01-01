package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"io"
	"net/http"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const runbookExportLimit = 64 << 20

func runbookStamp(name any, at any) string {
	if name == nil {
		return "—"
	}
	return name.(string) + " (" + time.UnixMilli(at.(int64)).In(korea).Format("2006-01-02 15:04") + ")"
}

func runbookDocument(run M) (wikiPage, string, []exportBlock) {
	var page wikiPage
	page.ID, page.Title, page.Updated = run["id"].(string), run["title"].(string), run["updated_at"].(int64)
	scope := "개인"
	if run["scope"] == "channel" {
		scope = "채널 · " + run["channel_name"].(string)
	}
	meta := fmt.Sprintf("%s   |   %s   |   완료 %d/%d단계   |   %s", scope, runbookLabels[run["status"].(string)], run["done_steps"], run["total_steps"], runbookStamp(run["creator_name"], run["started_at"]))
	var blocks []exportBlock
	add := func(text string) {
		if text != "" {
			blocks = append(blocks, exportBlock{runs: []exportRun{{text: text}}})
		}
	}
	add(run["category"].(string))
	add(run["summary_note"].(string))
	for i, s := range run["steps"].([]M) {
		title := fmt.Sprintf("%d. %s · %s", i+1, s["title"], runbookLabels[s["status"].(string)])
		blocks = append(blocks, exportBlock{kind: "heading", level: 2, runs: []exportRun{{text: title}}})
		add(s["guide"].(string))
		assignee, _ := s["assignee_name"].(string)
		if assignee == "" {
			assignee = "미지정"
		}
		approval := "해당 없음"
		if s["require_signoff"] == true {
			approval = runbookStamp(s["signoff_by_name"], s["signoff_at"])
			if s["signoff_by"] == nil {
				approval = "미승인"
			}
		}
		add("담당: " + assignee + "   ·   완료: " + runbookStamp(s["done_by_name"], s["done_at"]) + "   ·   승인: " + approval)
		if s["result_note"] != "" {
			add("결과: " + s["result_note"].(string))
		}
		for _, f := range s["files"].([]M) {
			id, name := f["id"].(string), f["name"].(string)
			page.Files = append(page.Files, scheduleFile{ID: id, Name: name})
			if f["mime"] == "image/png" || f["mime"] == "image/jpeg" {
				blocks = append(blocks, exportBlock{runs: []exportRun{{image: id, width: 100, text: name}}})
			} else {
				add("첨부: " + name)
			}
		}
	}
	return page, meta, blocks
}

// Check the session, live membership and attachment bindings in one snapshot.
// A removed screenshot must not survive inside a report still being generated.
func (a *app) canExportRun(ctx context.Context, uid, key, runID string, ids []string) bool {
	raw, err := json.Marshal(ids)
	if err != nil {
		return false
	}
	var ok int
	return a.db.QueryRowContext(ctx, `select 1 from runbook_runs b join sessions s on s.user_id=?1 and s.token_hash=?2
 join users u on u.id=s.user_id left join channels c on c.id=b.channel_id
 left join channel_members m on m.channel_id=c.id and m.user_id=u.id
 where b.id=?3 and s.expires_at>unixepoch() and u.is_active=1 and u.must_change_password=0
 and ((b.scope='personal' and b.creator_id=u.id) or (b.scope='channel' and c.type!='D' and m.user_id is not null))
 and not exists(select 1 from json_each(?4) j where not exists(
 select 1 from file_infos f join runbook_run_steps st on st.id=f.runbook_step_id
 where f.id=j.value and f.delete_at=0 and st.run_id=b.id))`, uid, key, runID, string(raw)).Scan(&ok) == nil
}

func (a *app) runImageLoader(uid, key, runID string) wordImageLoader {
	return func(pack exportPackage, id, stem string) (int, int, string, error) {
		if !validTeamID(id) || !a.canExportRun(pack.budget.ctx, uid, key, runID, []string{id}) {
			return 0, 0, "", forbidden
		}
		f, err := a.storage.openStoredFile(filepath.Join(a.dir, "files", id))
		if err != nil {
			return 0, 0, "", err
		}
		defer f.Close()
		if f.Size() > pack.budget.left {
			return 0, 0, "", exportTooLarge
		}
		cfg, kind, err := image.DecodeConfig(f)
		if err != nil || kind != "png" && kind != "jpeg" || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > ltMaxDim || cfg.Height > ltMaxDim || int64(cfg.Width)*int64(cfg.Height) > ltMaxPixels {
			return 0, 0, "", invalid
		}
		if kind == "jpeg" {
			kind = "jpg"
		}
		if _, err = f.Seek(0, io.SeekStart); err != nil {
			return 0, 0, "", err
		}
		entry, err := exportEntry(pack.z, stem+"."+kind, pack.modified)
		if err != nil {
			return 0, 0, "", err
		}
		// Decrypt directly into the ZIP, without plaintext files or a second image buffer.
		_, err = io.CopyN(exportBounded{entry, pack.budget}, f, f.Size())
		return cfg.Width, cfg.Height, kind, err
	}
}

func (a *app) exportRunbook(w http.ResponseWriter, r *http.Request, run M, user account, key string) {
	page, meta, blocks := runbookDocument(run)
	var buf bytes.Buffer
	budget := &exportBudget{ctx: r.Context(), left: runbookExportLimit}
	dst := exportBounded{w: &buf, budget: &exportBudget{ctx: r.Context(), left: runbookExportLimit}}
	err := a.writeWordDocument(dst, budget, page, meta, blocks, a.runImageLoader(user.Id, key, page.ID))
	if err != nil {
		if errors.Is(err, exportTooLarge) {
			reject(w, 413, "절차서 내보내기 용량 한도(64MB)를 초과했습니다.")
		} else {
			extrasError(w, err)
		}
		return
	}
	ids := make([]string, 0, len(page.Files))
	for _, f := range page.Files {
		ids = append(ids, f.ID)
	}
	if !a.canExportRun(r.Context(), user.Id, key, page.ID, ids) {
		extrasError(w, forbidden)
		return
	}
	name := "절차서_" + sanitizeExportName(page.Title) + ".docx"
	w.Header().Set("Content-Type", exportTypes["docx"])
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Disposition", "attachment; filename=\"runbook.docx\"; filename*=UTF-8''"+strings.ReplaceAll(url.QueryEscape(name), "+", "%20"))
	w.Header().Set("Content-Length", strconv.Itoa(buf.Len()))
	_, _ = io.Copy(w, io.LimitReader(&buf, int64(buf.Len())))
}
