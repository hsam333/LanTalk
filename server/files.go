package main

import (
	"bytes"
	"cmp"
	"database/sql"
	"errors"
	"fmt"
	"image"
	"image/color"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"golang.org/x/text/unicode/norm"
)

const fileLimit int64 = 10 << 30

var decoding = make(chan struct{}, 2)

func (a *app) initFiles(dir string) error {
	a.dir = dir
	for _, sub := range []string{"files/tmp", "thumbs"} {
		if e := os.MkdirAll(filepath.Join(dir, sub), 0700); e != nil {
			return e
		}
	}
	tmp := filepath.Join(dir, "files", "tmp")
	entries, e := os.ReadDir(tmp)
	if e != nil {
		return e
	}
	for _, f := range entries {
		if !f.IsDir() && strings.HasPrefix(f.Name(), "lm-part-") {
			if e := os.Remove(filepath.Join(tmp, f.Name())); e != nil {
				return e
			}
		}
	}
	// Run before listening, while the data directory is exclusively held.
	if e := a.sweep(); e != nil {
		return e
	}
	preserved := 0
	for _, sub := range []string{"files", "thumbs"} {
		entries, e := os.ReadDir(filepath.Join(dir, sub))
		if e != nil {
			return e
		}
		for _, f := range entries {
			if f.IsDir() {
				continue
			}
			id := strings.TrimSuffix(f.Name(), ".jpg")
			if _, e := uuid.Parse(id); e != nil {
				continue
			}
			var deleted int64
			e := a.db.QueryRow("select delete_at from file_infos where id=?", id).Scan(&deleted)
			if errors.Is(e, sql.ErrNoRows) {
				preserved++
				continue
			}
			if e != nil {
				return e
			}
			if deleted <= 0 {
				continue
			}
			if e := os.Remove(filepath.Join(dir, sub, f.Name())); e != nil {
				return e
			}
		}
	}
	a.preservedAttachments = preserved
	return a.storage.migrateFiles(dir)
}
func validFile(s string) bool {
	return utf8.ValidString(s) && len([]rune(s)) <= 256 && strings.Trim(s, " .") != "" && !strings.ContainsAny(s, "/\\:*?\"<>|") && strings.IndexFunc(s, unicode.IsControl) < 0 && filepath.IsLocal(s)
}
func (a *app) preview(src, dst string) bool {
	decoding <- struct{}{}
	defer func() { <-decoding }()
	f, e := a.storage.openStoredFile(src)
	if e != nil {
		return false
	}
	defer f.Close()
	cfg, _, e := image.DecodeConfig(f)
	if e != nil || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > 8192 || cfg.Height > 8192 || cfg.Width*cfg.Height > 12000000 {
		return false
	}
	if _, e = f.Seek(0, 0); e != nil {
		return false
	}
	img, _, e := image.Decode(f)
	if e != nil {
		return false
	}
	scale := max(1, (max(cfg.Width, cfg.Height)+1279)/1280)
	small := image.NewRGBA(image.Rect(0, 0, (cfg.Width+scale-1)/scale, (cfg.Height+scale-1)/scale))
	for y := 0; y < small.Bounds().Dy(); y++ {
		for x := 0; x < small.Bounds().Dx(); x++ {
			r, g, b, a := img.At(x*scale+img.Bounds().Min.X, y*scale+img.Bounds().Min.Y).RGBA()
			white := uint32(65535) - a
			small.SetRGBA(x, y, color.RGBA{R: uint8((r + white) >> 8), G: uint8((g + white) >> 8), B: uint8((b + white) >> 8), A: 255})
		}
	}
	var out bytes.Buffer
	if e = jpeg.Encode(&out, small, &jpeg.Options{Quality: 85}); e != nil {
		return false
	}
	_, e = a.storage.writeEncryptedFile(dst, &out)
	return e == nil
}
func (a *app) upload(w http.ResponseWriter, r *http.Request, cid, uid, key, scope string) {
	name := norm.NFC.String(r.URL.Query().Get("name"))
	if !validFile(name) {
		reject(w, 400, "파일 이름을 확인하세요")
		return
	}
	limit := a.limit
	if limit == 0 {
		limit = fileLimit
	}
	if r.ContentLength > limit {
		reject(w, 413, fmt.Sprintf("최대 첨부 용량은 %d바이트입니다", limit))
		return
	}
	var joined int64
	withoutChannel := scope == "personal" || scope == "wiki" || scope == "memo" || scope == "runbook"
	if !withoutChannel && a.db.QueryRow("select joined_seq from channel_members m join channels c on c.id=m.channel_id where m.channel_id=? and m.user_id=? and (?='' or c.type!='D')", cid, uid, scope).Scan(&joined) != nil {
		reject(w, 403, forbidden.text)
		return
	}
	fail := func() {
		reject(w, 500, "파일을 저장하지 못했습니다. 디스크 용량과 권한을 확인하세요")
	}
	tmp, e := os.CreateTemp(filepath.Join(a.dir, "files/tmp"), "lm-part-")
	if e != nil {
		fail()
		return
	}
	defer os.Remove(tmp.Name())
	n, e := a.storage.encryptStream(tmp, http.MaxBytesReader(w, r.Body, limit), limit)
	if e == nil {
		e = tmp.Sync()
	}
	ce := tmp.Close()
	var tooLarge *http.MaxBytesError
	if errors.As(e, &tooLarge) {
		reject(w, 413, "파일 크기 초과")
		return
	}
	if e != nil || ce != nil || r.Context().Err() != nil {
		fail()
		return
	}
	id := uuid.NewString()
	dst := filepath.Join(a.dir, "files", id)
	thumb := filepath.Join(a.dir, "thumbs", id+".jpg")
	for j := 0; j < 3; j++ {
		e = os.Rename(tmp.Name(), dst)
		if e == nil {
			break
		}
		time.Sleep(time.Duration(j+1) * 50 * time.Millisecond)
	}
	if e != nil {
		fail()
		return
	}
	saved := false
	defer func() {
		if !saved {
			_ = a.erase(id)
		}
	}()
	path := ""
	width, height := 0, 0
	mime := "application/octet-stream"
	if a.preview(dst, thumb) {
		path = id + ".jpg"
		if f, err := a.storage.openStoredFile(dst); err == nil {
			cfg, kind, err := image.DecodeConfig(f)
			f.Close()
			if err == nil && cfg.Width > 0 && cfg.Height > 0 && cfg.Width <= ltMaxDim && cfg.Height <= ltMaxDim && cfg.Width*cfg.Height <= ltMaxPixels {
				width, height = cfg.Width, cfg.Height
				if kind == "png" || kind == "jpeg" || kind == "gif" {
					mime = "image/" + kind
				}
			}
		}
	}
	res, e := a.db.ExecContext(r.Context(), `insert into file_infos(id,uploader_id,channel_id,original_name_nfc,mime_type,size_bytes,storage_path,preview_path,created_at,width,height,pending_scope)
 select ?,?,nullif(?,''),lt_enc(?),?,?,?,?,?,?,?,? where (? or exists(select 1 from channel_members where user_id=? and channel_id=? and joined_seq=?)) and exists(select 1 from sessions where token_hash=? and user_id=? and expires_at>unixepoch())`, id, uid, cid, name, mime, n, id, path, time.Now().UnixMilli(), width, height, scope, withoutChannel, uid, cid, joined, key, uid)
	if e != nil {
		fail()
		return
	}
	if count, _ := res.RowsAffected(); count != 1 {
		reject(w, 403, forbidden.text)
		return
	}
	saved = true
	if r.Context().Err() != nil {
		a.discard(w, id, uid)
		return
	}
	reply(w, 200, M{"id": id, "name": name, "size": n, "preview": path != "", "width": width, "height": height})
}

type fileListItem struct {
	ID               string `json:"id"`
	Name             string `json:"name"`
	Size             int64  `json:"size"`
	Preview          bool   `json:"preview"`
	Kind             string `json:"kind"`
	Source           string `json:"source"`
	CreatedAt        int64  `json:"created_at"`
	UploaderID       string `json:"uploader_id"`
	UploaderName     string `json:"uploader_name"`
	UploaderUsername string `json:"uploader_username"`
	CanDelete        bool   `json:"can_delete"`
	Location         string `json:"location"`
	Summary          string `json:"summary"`
	ChannelID        string `json:"channel_id"`
	ChannelType      string `json:"channel_type"`
	PostID           string `json:"post_id"`
	RootID           string `json:"root_id"`
	CreatedSeq       int64  `json:"created_seq"`
	ScheduleID       string `json:"schedule_id"`
	ScheduleScope    string `json:"schedule_scope"`
	ScheduleStartAt  int64  `json:"schedule_start_at"`
	WikiID           string `json:"wiki_id"`
}

type fileList struct {
	Items      []fileListItem `json:"items"`
	TotalCount int64          `json:"total_count"`
	TotalBytes int64          `json:"total_bytes"`
	HasMore    bool           `json:"has_more"`
}

var fileExtensions = map[string]string{
	"png": "image", "jpg": "image", "jpeg": "image", "gif": "image", "webp": "image", "bmp": "image", "svg": "image", "ico": "image", "heic": "image", "tif": "image", "tiff": "image",
	"pdf": "document", "doc": "document", "docx": "document", "xls": "document", "xlsx": "document", "ppt": "document", "pptx": "document", "hwp": "document", "hwpx": "document", "txt": "document", "md": "document", "csv": "document", "rtf": "document", "odt": "document", "ods": "document", "odp": "document",
	"zip": "archive", "7z": "archive", "rar": "archive", "tar": "archive", "gz": "archive", "tgz": "archive", "bz2": "archive", "xz": "archive",
}

func classifyFile(name string, preview bool) string {
	if preview {
		return "image"
	}
	if kind := fileExtensions[strings.TrimPrefix(strings.ToLower(filepath.Ext(name)), ".")]; kind != "" {
		return kind
	}
	return "other"
}
func fileSearchText(s string) string { return strings.ToLower(norm.NFC.String(s)) }
func fileOrder(order string, a, b fileListItem) int {
	switch order {
	case "oldest":
		if c := cmp.Compare(a.CreatedAt, b.CreatedAt); c != 0 {
			return c
		}
		return strings.Compare(a.ID, b.ID)
	case "size_desc":
		if c := cmp.Compare(b.Size, a.Size); c != 0 {
			return c
		}
	case "name_asc":
		if c := strings.Compare(fileSearchText(a.Name), fileSearchText(b.Name)); c != 0 {
			return c
		}
	}
	if c := cmp.Compare(b.CreatedAt, a.CreatedAt); c != 0 {
		return c
	}
	return strings.Compare(b.ID, a.ID)
}

// The listing uses the download membership and private-root check for linked files.
// Only active attachment locations belong here, even when download allows direct access.
const visibleFilesSQL = `with viewer(id) as (values (?)), visible as (
 select f.id, lt_dec(f.original_name_nfc) as original_name_nfc, f.size_bytes, f.preview_path!='' as preview, f.created_at,
        f.uploader_id, u.display_name, u.username,
        (f.uploader_id=viewer.id and (w.id is null or w.is_locked=0 or w.created_by=viewer.id
         or u.role='admin')) as can_delete,
        case when s.id is not null then 'schedule' when w.id is not null then 'wiki'
             when c.type='D' then 'dm' else 'channel' end as source,
        case when s.scope='personal' then '내 일정 · '||lt_dec(s.title)
             when s.scope='channel' then lt_dec(c.name)||' · '||lt_dec(s.title)
             when w.id is not null then lt_dec(w.title) when c.type='D' then coalesce(peer.display_name,'')
             else lt_dec(c.name) end as location,
        lt_dec(coalesce(s.memo,w.content,p.message,'')) as summary,
        lt_dec(coalesce(s.title,w.title,'')) as content_title,
        case when w.id is not null then lt_dec(w.content)||' '||lt_dec(w.search_text) else lt_dec(coalesce(s.memo,p.search_text_nfc,'')) end as content_text,
        coalesce(c.id,'') as channel_id, coalesce(c.type,'') as channel_type,
        coalesce(p.id,'') as post_id, coalesce(p.root_id,'') as root_id,
        coalesce(p.created_seq,0) as created_seq, coalesce(s.id,'') as schedule_id,
        coalesce(s.scope,'') as schedule_scope, coalesce(s.start_at,0) as schedule_start_at,
        coalesce(w.id,'') as wiki_id
 from file_infos f cross join viewer
 join users u on u.id=f.uploader_id
 left join channel_members m on m.channel_id=f.channel_id and m.user_id=viewer.id
 left join channels c on c.id=m.channel_id
 left join users peer on peer.id=case when c.dm_user_a=viewer.id then c.dm_user_b else c.dm_user_a end
 left join schedules s on s.id=f.schedule_id and f.post_id is null and f.wiki_id is null
 left join wiki_pages w on w.id=f.wiki_id and f.post_id is null and f.schedule_id is null
 left join posts p on p.id=f.post_id and p.channel_id=f.channel_id
 left join posts root on root.id=p.root_id and root.channel_id=p.channel_id
 where f.delete_at=0 and f.is_preserved=0 and f.memo_id is null and f.runbook_step_id is null and f.pending_scope not in ('memo','runbook') and (
   (s.scope='personal' and f.channel_id is null and s.owner_id=viewer.id)
   or (s.scope='channel' and s.channel_id=m.channel_id)
   or (w.deleted_at=0 and f.channel_id is null)
   or (f.schedule_id is null and f.wiki_id is null and p.delete_at=0 and m.user_id is not null
       and (c.type!='P' or coalesce(root.created_seq,p.created_seq)>=m.joined_seq))
 )
)
`

func (a *app) listFiles(w http.ResponseWriter, r *http.Request, uid string) {
	q, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		reject(w, 400, invalid.text)
		return
	}
	param := func(name, fallback string) string {
		if !q.Has(name) {
			return fallback
		}
		return q.Get(name)
	}
	source, kind, mine := param("source", "all"), param("kind", "all"), param("mine", "0")
	order, scope := param("sort", "recent"), param("scope", "all")
	limit, limitErr := strconv.Atoi(param("limit", "200"))
	offset, offsetErr := strconv.ParseInt(param("offset", "0"), 10, 64)
	if !slices.Contains([]string{"all", "channel", "dm", "schedule", "wiki"}, source) ||
		!slices.Contains([]string{"all", "image", "document", "archive", "other"}, kind) ||
		(mine != "0" && mine != "1") || !slices.Contains([]string{"recent", "oldest", "size_desc", "name_asc"}, order) || !slices.Contains([]string{"name", "content", "sender", "all"}, scope) ||
		limitErr != nil || limit < 1 || limit > 500 || offsetErr != nil || offset < 0 {
		reject(w, 400, invalid.text)
		return
	}

	// Keep the membership check, totals, and page on the same database snapshot.
	ctx := r.Context()
	fail := func() { reject(w, 500, "파일 목록을 불러올 수 없습니다") }
	tx, err := a.db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		fail()
		return
	}
	defer tx.Rollback()

	args := []any{uid}
	var filters []string
	if cid := q.Get("channel_id"); cid != "" {
		var member bool
		err := tx.QueryRowContext(ctx, `select exists(select 1 from channel_members m
 join channels c on c.id=m.channel_id where m.channel_id=? and m.user_id=?)`, cid, uid).Scan(&member)
		if err != nil {
			fail()
			return
		}
		if !member {
			reject(w, 403, forbidden.text)
			return
		}
		filters = append(filters, "channel_id=? and source in ('channel','dm','schedule')")
		args = append(args, cid)
	}
	if source != "all" {
		filters = append(filters, "source=?")
		args = append(args, source)
	}
	if mine == "1" {
		filters = append(filters, "uploader_id=?")
		args = append(args, uid)
	}
	from := " from visible"
	if len(filters) > 0 {
		from += " where " + strings.Join(filters, " and ")
	}
	// SQL enforces visibility and the non-content narrowing predicates. Scan
	// authorized rows once; classify/search/order on decrypted fields in Go.
	rows, err := tx.QueryContext(ctx, visibleFilesSQL+`select id,original_name_nfc,size_bytes,preview,source,created_at,
 uploader_id,display_name,username,can_delete,location,summary,channel_id,channel_type,post_id,root_id,created_seq,
 schedule_id,schedule_scope,schedule_start_at,wiki_id,content_title,content_text`+from, args...)
	if err != nil {
		fail()
		return
	}
	defer rows.Close()
	result := fileList{Items: []fileListItem{}}
	items := []fileListItem{}
	query := fileSearchText(strings.TrimSpace(q.Get("q")))
	matches := func(values ...string) bool {
		for _, value := range values {
			if strings.Contains(fileSearchText(value), query) {
				return true
			}
		}
		return false
	}
	for rows.Next() {
		var i fileListItem
		var title, body string
		if err = rows.Scan(&i.ID, &i.Name, &i.Size, &i.Preview, &i.Source, &i.CreatedAt,
			&i.UploaderID, &i.UploaderName, &i.UploaderUsername, &i.CanDelete, &i.Location, &i.Summary,
			&i.ChannelID, &i.ChannelType, &i.PostID, &i.RootID, &i.CreatedSeq, &i.ScheduleID, &i.ScheduleScope,
			&i.ScheduleStartAt, &i.WikiID, &title, &body); err != nil {
			fail()
			return
		}
		i.Kind = classifyFile(i.Name, i.Preview)
		if kind != "all" && i.Kind != kind {
			continue
		}
		if query != "" {
			found := false
			switch scope {
			case "name":
				found = matches(i.Name)
			case "content":
				found = matches(title, body)
			case "sender":
				found = matches(i.UploaderName, i.UploaderUsername)
			default:
				found = matches(i.Name, title, body, i.UploaderName, i.UploaderUsername)
			}
			if !found {
				continue
			}
		}
		result.TotalCount++
		result.TotalBytes += i.Size
		if utf8.RuneCountInString(i.Summary) > 500 {
			i.Summary = string([]rune(i.Summary)[:500])
		}
		items = append(items, i)
	}
	if err = rows.Err(); err != nil {
		fail()
		return
	}
	if err = rows.Close(); err != nil {
		fail()
		return
	}
	if err = tx.Commit(); err != nil {
		fail()
		return
	}
	if offset < result.TotalCount {
		slices.SortFunc(items, func(a, b fileListItem) int { return fileOrder(order, a, b) })
		end := offset + min(int64(limit), result.TotalCount-offset)
		result.Items = items[offset:end]
	}
	result.HasMore = offset < result.TotalCount-int64(len(result.Items))
	reply(w, 200, result)
}

func (a *app) deleteOwnFiles(w http.ResponseWriter, r *http.Request, uid, key string, ids []string) {
	if len(ids) == 0 || len(ids) > 1000 {
		reject(w, 400, invalid.text)
		return
	}
	seen := make(map[string]bool, len(ids))
	for _, id := range ids {
		if seen[id] {
			reject(w, 400, invalid.text)
			return
		}
		seen[id] = true
	}

	ctx := r.Context()
	fail := func() { reject(w, 500, "첨부 삭제에 실패했습니다") }
	tx, err := a.db.BeginTx(ctx, nil)
	if err != nil {
		fail()
		return
	}
	defer tx.Rollback()
	if !live(tx, key) {
		reject(w, 403, forbidden.text)
		return
	}

	o := operation{tx: tx}
	channels, calendars := map[string]bool{}, map[string]bool{}
	wikiChanged := false
	now := time.Now().UnixMilli()
	type deletionTarget struct{ id, cid, pid, sid, wid string }
	targets := make([]deletionTarget, 0, len(ids))
	for _, id := range ids {
		var cid, pid, sid, wid string
		err := tx.QueryRowContext(ctx, visibleFilesSQL+
			"select channel_id,post_id,schedule_id,wiki_id from visible where id=? and can_delete", uid, id).
			Scan(&cid, &pid, &sid, &wid)
		if errors.Is(err, sql.ErrNoRows) {
			reject(w, 403, forbidden.text)
			return
		}
		if err != nil {
			fail()
			return
		}
		targets = append(targets, deletionTarget{id, cid, pid, sid, wid})
	}
	if err = wikiDeleteGuard(tx, ids); err != nil {
		if !writeWikiConflict(w, err) {
			fail()
		}
		return
	}
	for _, target := range targets {
		id, cid, pid, sid, wid := target.id, target.cid, target.pid, target.sid, target.wid
		if pid != "" {
			_, err = tx.ExecContext(ctx, `update file_infos
 set delete_at=?,size_bytes=0,preview_path='',storage_path='' where id=? and delete_at=0`, now, id)
			if err == nil {
				_, err = o.event(cid, "post_edited", pid)
			}
			channels[cid] = true
		} else {
			_, err = tx.ExecContext(ctx, "delete from file_infos where id=?", id)
			if sid != "" {
				calendars[sid] = true
			}
			wikiChanged = wikiChanged || wid != ""
		}
		if err != nil {
			fail()
			return
		}
	}
	if err := tx.Commit(); err != nil {
		fail()
		return
	}
	for _, id := range ids {
		_ = a.erase(id) // Failed removals are retried by sweep.
	}
	for cid := range channels {
		a.notifyChannel(cid)
	}
	for sid := range calendars {
		a.notifySchedule(sid)
	}
	if wikiChanged {
		a.signalWiki()
	}
	reply(w, 200, M{"deleted": len(ids)})
}

// Downloads and bookmarks must apply the same live membership and ownership checks.
// ?1 is the viewer and ?2 is the file ID. Private attachment scopes take precedence over general grants.
const downloadableFileSQL = `select lt_dec(f.original_name_nfc),f.preview_path,f.size_bytes from file_infos f
 left join channel_members m on m.channel_id=f.channel_id and m.user_id=?1 left join channels c on c.id=m.channel_id
 left join schedules s on s.id=f.schedule_id
 left join wiki_pages w on w.id=f.wiki_id
 left join posts p on p.id=f.post_id and f.channel_id=p.channel_id left join posts root on root.id=p.root_id
 where f.id=?2 and f.delete_at=0 and case
 when f.runbook_step_id is not null then exists(
 select 1 from runbook_run_steps st join runbook_runs b on b.id=st.run_id
 left join channels rc on rc.id=b.channel_id
 left join channel_members rm on rm.channel_id=b.channel_id and rm.user_id=?1
 where st.id=f.runbook_step_id and ((b.scope='personal' and b.creator_id=?1) or (b.scope='channel' and rc.type!='D' and rm.user_id is not null)))
 when f.pending_scope='runbook' then f.uploader_id=?1
 when f.memo_id is not null then exists(select 1 from personal_memos where id=f.memo_id and user_id=?1)
 when f.pending_scope='memo' then f.uploader_id=?1
 else (f.is_preserved=1 and exists(select 1 from users where id=?1 and role='admin' and is_active=1))
 or (s.scope='personal' and s.owner_id=?1) or (s.scope='channel' and m.channel_id=s.channel_id)
 or (w.deleted_at=0 or w.created_by=?1 or (w.id is not null and exists(select 1 from users where id=?1 and role='admin' and is_active=1)))
 or (f.wiki_id is null and f.schedule_id is null and f.is_preserved=0 and ((f.post_id is null and (f.channel_id is null or m.user_id is not null) and f.uploader_id=?1) or (m.user_id is not null and p.delete_at=0 and (c.type!='P' or coalesce(root.created_seq,p.created_seq)>=m.joined_seq))))
 end`

func (a *app) download(w http.ResponseWriter, r *http.Request, parts []string, uid string) {
	if len(parts) != 2 && !(len(parts) == 3 && (parts[2] == "preview" || parts[2] == "thumb")) {
		reject(w, 404, missing.text)
		return
	}
	id := parts[1]
	if _, e := uuid.Parse(id); e != nil {
		reject(w, 404, missing.text)
		return
	}
	var name, thumb string
	var plainSize int64
	e := a.db.QueryRow(downloadableFileSQL, uid, id).Scan(&name, &thumb, &plainSize)
	if e != nil {
		reject(w, 403, forbidden.text)
		return
	}
	file := filepath.Join(a.dir, "files", id)
	if len(parts) == 3 {
		if thumb == "" {
			reject(w, 404, missing.text)
			return
		}
		file = filepath.Join(a.dir, "thumbs", id+".jpg")
		w.Header().Set("Content-Type", "image/jpeg")
	} else {
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=\"download\"; filename*=UTF-8''%s", strings.ReplaceAll(url.QueryEscape(name), "+", "%20")))
	}
	reader, e := a.storage.openStoredFile(file)
	if e != nil {
		w.Header().Del("Content-Disposition")
		reject(w, 404, missing.text)
		return
	}
	defer reader.Close()
	if len(parts) == 2 && reader.Size() != plainSize {
		w.Header().Del("Content-Disposition")
		reject(w, 404, missing.text)
		return
	}
	st, e := reader.Stat()
	if e != nil {
		w.Header().Del("Content-Disposition")
		reject(w, 404, missing.text)
		return
	}
	http.ServeContent(w, r, "", st.ModTime(), reader)
}
