package main

import (
	"bytes"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
)

const meetingExportLimit = 32 << 20

var meetingLabels = map[string]string{
	"scheduled": "예정", "in_progress": "진행 중", "completed": "완료",
	"low": "낮음", "normal": "보통", "high": "높음",
	"todo": "대기", "doing": "진행", "done": "완료",
}

func meetingDocument(m M, extraNames map[string]string) (string, []exportBlock) {
	scope := "개인"
	if m["scope"] == "channel" {
		scope = "채널 · " + m["channel_name"].(string)
	}
	date := m["meeting_date"].(string)
	start, end := m["start_time"].(string), m["end_time"].(string)
	if start != "" {
		date += " " + start
	}
	if end != "" {
		date += " ~ " + end
	}
	meta := date + "   |   " + scope + "   |   " + meetingLabels[m["status"].(string)]
	var blocks []exportBlock
	add := func(kind, text string) {
		blocks = append(blocks, exportBlock{kind: kind, level: 2, runs: []exportRun{{text: text}}})
	}
	var attendees []string
	names := map[string]string{}
	for _, u := range m["attendees"].([]M) {
		name := u["display_name"].(string)
		names[u["id"].(string)] = name
		attendees = append(attendees, name)
	}
	add("heading", "참석자")
	add("paragraph", strings.Join(attendees, ", "))
	add("heading", "안건")
	for _, item := range m["agenda"].([]meetingAgenda) {
		label := "[미완료] "
		if item.Done {
			label = "[완료] "
		}
		add("paragraph", label+item.Title)
		if item.Notes != "" {
			add("paragraph", item.Notes)
		}
	}
	add("heading", "결정 사항")
	for _, item := range m["decisions"].([]meetingDecision) {
		text := item.Text
		if item.Owner != "" {
			name := names[item.Owner]
			if name == "" {
				name = extraNames[item.Owner]
			}
			if name == "" {
				name = item.Owner
			}
			text += "   ·   담당: " + name
		}
		add("paragraph", text)
	}
	add("heading", "회의 메모")
	add("paragraph", m["notes"].(string))
	add("heading", "후속 업무")
	table := &exportTable{widths: []int{42, 16, 18, 12, 12}}
	row := func(values ...string) {
		r := len(table.cells)
		cells := make([]exportCell, len(values))
		for c, v := range values {
			cells[c] = exportCell{anchor: ltCoord{r, c}, cols: 1, rows: 1, header: r == 0, runs: []exportRun{{text: v}}}
		}
		table.cells = append(table.cells, cells)
		table.heights = append(table.heights, 0)
	}
	row("업무", "담당자", "기한", "우선순위", "등록 상태")
	for _, action := range m["actions"].([]M) {
		name, _ := action["assignee_name"].(string)
		state := "미등록"
		if s, ok := action["task_status"].(string); ok {
			state = meetingLabels[s]
		}
		row(action["title"].(string), name, action["due_date"].(string), meetingLabels[action["priority"].(string)], state)
	}
	blocks = append(blocks, exportBlock{kind: "table", table: table})
	return meta, blocks
}

// Build from a single authorized snapshot outside the writer lock. Treat every
// string as plain text, never as markup or an image reference.
func (a *app) exportMeeting(w http.ResponseWriter, r *http.Request, m M, user account, key string) {
	var page wikiPage
	page.Title, page.Updated = m["title"].(string), m["updated_at"].(int64)
	extraNames := map[string]string{}
	for _, item := range m["decisions"].([]meetingDecision) {
		if item.Owner != "" && extraNames[item.Owner] == "" {
			var dn string
			if err := a.db.QueryRowContext(r.Context(), "select display_name from users where id=?", item.Owner).Scan(&dn); err == nil && dn != "" {
				extraNames[item.Owner] = dn
			}
		}
	}
	meta, blocks := meetingDocument(m, extraNames)
	var buf bytes.Buffer
	budget := &exportBudget{ctx: r.Context(), left: meetingExportLimit}
	dst := exportBounded{w: &buf, budget: &exportBudget{ctx: r.Context(), left: meetingExportLimit}}
	if err := a.writeWordDocument(dst, budget, page, meta, blocks, user, key); err != nil {
		if errors.Is(err, exportTooLarge) {
			reject(w, 413, "회의록 내보내기 용량 한도(32MB)를 초과했습니다.")
		} else {
			reject(w, 500, "회의록 내보내기에 실패했습니다.")
		}
		return
	}
	var ok int
	err := a.db.QueryRowContext(r.Context(), `select 1 from meetings b join sessions s on s.user_id=? and s.token_hash=?
 join users u on u.id=s.user_id left join channels c on c.id=b.channel_id
 left join channel_members cm on cm.channel_id=c.id and cm.user_id=u.id
 where b.id=? and s.expires_at>unixepoch() and u.is_active=1 and u.must_change_password=0
 and ((b.scope='personal' and b.creator_id=u.id) or (b.scope='channel' and c.type!='D' and cm.user_id is not null))`, user.Id, key, m["id"]).Scan(&ok)
	if err != nil {
		extrasError(w, forbidden)
		return
	}
	name := "회의록_" + sanitizeExportName(page.Title) + ".docx"
	w.Header().Set("Content-Type", exportTypes["docx"])
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Disposition", "attachment; filename=\"minutes.docx\"; filename*=UTF-8''"+strings.ReplaceAll(url.QueryEscape(name), "+", "%20"))
	w.Header().Set("Content-Length", strconv.Itoa(buf.Len()))
	_, _ = io.Copy(w, io.LimitReader(&buf, int64(buf.Len())))
}
