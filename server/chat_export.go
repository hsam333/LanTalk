package main

import (
	"bytes"
	"fmt"
	"html"
	"io"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const chatExportLimit = 64 << 20

var chatTooLarge = problem{413, "내보낼 대화량이 너무 많습니다. 기간을 나누어 내보내세요."}

func chatRange(q url.Values) (int64, int64, error) {
	bounds := [2]int64{0, math.MaxInt64}
	for i, name := range []string{"from_ms", "to_ms"} {
		if !q.Has(name) {
			continue
		}
		ms, err := strconv.ParseInt(q.Get(name), 10, 64)
		if len(q[name]) != 1 || err != nil || ms < 0 {
			return 0, 0, invalid
		}
		bounds[i] = ms
	}
	if bounds[0] > bounds[1] {
		return 0, 0, invalid
	}
	return bounds[0], bounds[1], nil
}

func (a *app) chatExport(w http.ResponseWriter, r *http.Request, cid string, user account, key string) {
	q, err := url.ParseQuery(r.URL.RawQuery)
	format := q.Get("format")
	if err != nil || len(q["format"]) != 1 || format != "txt" && format != "html" {
		extrasError(w, invalid)
		return
	}
	from, to, err := chatRange(q)
	if err != nil {
		extrasError(w, err)
		return
	}
	tx, err := a.db.BeginTx(r.Context(), nil)
	if err != nil {
		extrasError(w, err)
		return
	}
	defer tx.Rollback()
	if !live(tx, key) {
		reject(w, 401, "세션이 만료되었습니다")
		return
	}
	op := operation{tx: tx, user: user}
	ch, title, err := op.memberChannel(cid)
	if err != nil {
		extrasError(w, err)
		return
	}
	// Finish the bounded buffer before sending any bytes, so a limit failure
	// always returns a JSON error and releases the snapshot before download.
	var buf bytes.Buffer
	if err = ch.renderChat(&buf, title, format, from, to); err == nil {
		err = tx.Commit()
	}
	if err != nil {
		extrasError(w, err)
		return
	}
	filename := "랜톡_" + sanitizeExportName(title) + "_" + time.Now().Format("20060102") + "." + format
	h := w.Header()
	h.Set("Content-Disposition", `attachment; filename="chat.`+format+`"; filename*=UTF-8''`+strings.ReplaceAll(url.QueryEscape(filename), "+", "%20"))
	h.Set("Content-Length", strconv.Itoa(buf.Len()))
	h.Set("Cache-Control", "no-store")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Type", "text/plain; charset=utf-8")
	if format == "html" {
		h.Set("Content-Type", "text/html; charset=utf-8")
		h.Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
	}
	w, r.Body = idleIO(w, r.Body, time.Minute)
	_, _ = io.Copy(w, io.LimitReader(&buf, int64(buf.Len())))
}

func (ch conversation) renderChat(buf *bytes.Buffer, title, format string, from, to int64) error {
	rows, err := ch.tx.Query(`select p.created_at,u.display_name,u.username,coalesce(author.display_name,''),
 case when p.delete_at>0 then '[삭제된 메시지]' else lt_dec(p.message) end,
 case when p.delete_at>0 then '' else coalesce((select group_concat(
 case when f.delete_at>0 then '[삭제된 파일]' else '[첨부: '||lt_dec(f.original_name_nfc)||' ('||f.size_bytes||' B)]' end,
 char(10) order by f.created_at,f.id) from file_infos f where f.post_id=p.id),'') end
 from posts p `+joins+` left join users author on author.id=root.user_id where `+visible+`
 and p.created_at between ? and ? order by p.created_seq limit 50001`, ch.id, ch.min, from, to)
	if err != nil {
		return err
	}
	defer rows.Close()
	if format == "html" {
		buf.WriteString(`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>` + html.EscapeString(title) + `</title><style>body{background:#ffffff;color:#111113;max-width:52rem;margin:2rem auto;padding:1rem;font:16px/1.6 sans-serif;overflow-wrap:anywhere}article{white-space:pre-wrap;border-top:1px solid #e6e6e9;padding:1rem 0}b{color:#18181b}</style></head><body><h1>` + html.EscapeString(title) + `</h1>`)
	} else {
		buf.WriteString("\xef\xbb\xbf랜톡 대화 기록 · " + title + "\r\n\r\n")
	}
	for count := 0; rows.Next(); count++ {
		if count >= 50000 {
			return chatTooLarge
		}
		var at int64
		var display, username, author, message, files string
		if err = rows.Scan(&at, &display, &username, &author, &message, &files); err != nil {
			return err
		}
		label := fmt.Sprintf("[%s] %s (@%s): ", time.UnixMilli(at).Format("2006-01-02 15:04"), display, username)
		if author != "" {
			message = "[답글 → " + author + "] " + message
		}
		if files != "" {
			message = strings.TrimSuffix(message, "\n") + "\n" + files
		}
		if format == "html" {
			buf.WriteString("<article><b>" + html.EscapeString(label) + "</b>" + html.EscapeString(message) + "</article>")
		} else {
			buf.WriteString(label + message + "\r\n")
		}
		if buf.Len() > chatExportLimit {
			return chatTooLarge
		}
	}
	if format == "html" {
		buf.WriteString("</body></html>")
	}
	if buf.Len() > chatExportLimit {
		return chatTooLarge
	}
	return rows.Err()
}
