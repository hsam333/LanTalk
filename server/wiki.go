package main

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"golang.org/x/text/unicode/norm"
)

type wikiInput struct {
	Parent             *string         `json:"parent_id"`
	Title              *string         `json:"title"`
	Content            *string         `json:"content"`
	Tags               *[]string       `json:"tags"`
	Summary            string          `json:"summary"`
	Base               int             `json:"base_version"`
	Force              bool            `json:"force"`
	Files              []string        `json:"file_ids"`
	Add                []string        `json:"add_file_ids"`
	Remove             []string        `json:"remove_file_ids"`
	Locked             *bool           `json:"locked"`
	Starred            *bool           `json:"starred"`
	Channel            string          `json:"channel_id"`
	Icon               json.RawMessage `json:"icon"`
	BaseIcon           json.RawMessage `json:"base_icon"`
	Format             json.RawMessage `json:"content_format"`
	AllowMissingImages bool            `json:"allow_missing_images"`
}

type wikiSummary struct {
	ID         string   `json:"id"`
	Parent     string   `json:"parent_id"`
	Title      string   `json:"title"`
	Tags       []string `json:"tags"`
	Sort       int      `json:"sort_order"`
	Version    int      `json:"version"`
	Locked     bool     `json:"is_locked"`
	Locker     string   `json:"locked_by"`
	Author     string   `json:"created_by"`
	AuthorName string   `json:"author_name"`
	Editor     string   `json:"updated_by"`
	EditorName string   `json:"editor_name"`
	Created    int64    `json:"created_at"`
	Updated    int64    `json:"updated_at"`
	Deleted    int64    `json:"deleted_at"`
	Starred    bool     `json:"starred"`
	Snippet    string   `json:"snippet"`
	Icon       string   `json:"icon"`
	Format     int      `json:"content_format"`
}
type wikiPage struct {
	wikiSummary
	Content   string         `json:"content"`
	Files     []scheduleFile `json:"files"`
	Backlinks []M            `json:"backlinks"`
	Search    string         `json:"-"`
}

const wikiSelect = `select w.id,coalesce(w.parent_id,''),lt_dec(w.title),lt_dec(w.tags_json),w.sort_order,w.version,
 w.is_locked,coalesce(w.locked_by,''),w.created_by,a.display_name,w.updated_by,e.display_name,
 w.created_at,w.updated_at,w.deleted_at,s.page_id is not null,w.icon,w.content_format,`
const wikiFrom = ` from wiki_pages w join users a on a.id=w.created_by join users e on e.id=w.updated_by
 left join wiki_stars s on s.page_id=w.id and s.user_id=? where `

func scanWiki(row calendarScanner) (wikiPage, error) {
	var p wikiPage
	var tags string
	err := row.Scan(&p.ID, &p.Parent, &p.Title, &tags, &p.Sort, &p.Version, &p.Locked, &p.Locker, &p.Author, &p.AuthorName,
		&p.Editor, &p.EditorName, &p.Created, &p.Updated, &p.Deleted, &p.Starred, &p.Icon, &p.Format, &p.Content, &p.Search)
	if err == nil {
		err = json.Unmarshal([]byte(tags), &p.Tags)
	}
	return p, err
}

func wikiText(s string) string { return norm.NFC.String(strings.TrimSpace(s)) }

func wikiExcerpt(body string, start int) string {
	for n := 0; start > 0 && n < 40; n++ {
		_, size := utf8.DecodeLastRuneInString(body[:start])
		start -= size
	}
	end := start
	for n := 0; end < len(body) && n < 120; n++ {
		_, size := utf8.DecodeRuneInString(body[end:])
		end += size
	}
	return strings.Join(strings.Fields(body[start:end]), " ")
}

func (o *operation) wikiList(r *http.Request) ([]wikiSummary, error) {
	args := r.URL.Query()
	q, tag := strings.ToLower(wikiText(args.Get("q"))), wikiText(args.Get("tag"))
	// Avoid loading whole documents for ordinary tree refreshes.
	body := "case when w.content_format=1 then substr(lt_dec(w.search_text),1,120) else substr(lt_dec(w.content),1,120) end"
	if q != "" {
		body = "case when w.content_format=1 then lt_dec(w.search_text) else lt_dec(w.content) end"
	}
	filter, order := "w.deleted_at=0", "w.sort_order,w.updated_at desc,w.id"
	if args.Get("trashed") == "1" {
		filter, order = "w.deleted_at>0", "w.deleted_at desc,w.id"
		if o.user.Role != "admin" {
			filter += " and w.created_by=?1"
		}
	}
	if args.Get("starred") == "1" {
		filter += " and w.deleted_at=0 and s.page_id is not null"
	}
	rows, err := o.tx.Query(wikiSelect+body+",''"+wikiFrom+filter+" order by "+order, o.user.Id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []wikiSummary{}
	for rows.Next() {
		p, err := scanWiki(rows)
		if err != nil {
			return nil, err
		}
		if tag != "" && !slices.Contains(p.Tags, tag) {
			continue
		}
		start := 0
		if q != "" {
			p.Content = norm.NFC.String(p.Content)
			lower := strings.ToLower(p.Content)
			match := strings.Index(lower, q)
			if match < 0 && !strings.Contains(strings.ToLower(p.Title), q) && !slices.ContainsFunc(p.Tags, func(t string) bool { return strings.Contains(strings.ToLower(t), q) }) {
				continue
			}
			// Lowercasing can change byte widths. Map the match back by rune count.
			if match > 0 {
				for n := utf8.RuneCountInString(lower[:match]); n > 0; n-- {
					_, size := utf8.DecodeRuneInString(p.Content[start:])
					start += size
				}
			}
		}
		p.Snippet = wikiExcerpt(p.Content, start)
		out = append(out, p.wikiSummary)
	}
	return out, rows.Err()
}

func (o *operation) wikiItem(id string) (wikiPage, error) {
	p, err := scanWiki(o.tx.QueryRow(wikiSelect+"lt_dec(w.content),lt_dec(w.search_text)"+wikiFrom+"w.id=?", o.user.Id, id))
	if errors.Is(err, sql.ErrNoRows) {
		return p, missing
	}
	if err == nil && p.Deleted != 0 && !p.managedBy(o.user) {
		return p, forbidden
	}
	body := p.Content
	if p.Format == 1 {
		body = p.Search
	}
	p.Snippet = wikiExcerpt(body, 0)
	return p, err
}
func (p wikiPage) managedBy(u account) bool { return u.Id == p.Author || u.Role == "admin" }

func (o *operation) wikiDetail(p wikiPage) (wikiPage, error) {
	p, err := o.wikiExportFiles(p)
	if err != nil {
		return p, err
	}
	p.Backlinks, err = o.wikiBacklinks(p)
	return p, err
}

func (o *operation) wikiExportFiles(p wikiPage) (wikiPage, error) {
	rows, err := o.tx.Query(`select id,case when delete_at=0 then lt_dec(original_name_nfc) else '' end,size_bytes,preview_path!='',delete_at>0,coalesce(width,0),coalesce(height,0)
 from file_infos where wiki_id=? order by created_at,id`, p.ID)
	if err != nil {
		return p, err
	}
	defer rows.Close()
	p.Files = []scheduleFile{}
	for rows.Next() {
		var f scheduleFile
		if err = rows.Scan(&f.ID, &f.Name, &f.Size, &f.Preview, &f.Deleted, &f.Width, &f.Height); err != nil {
			return p, err
		}
		p.Files = append(p.Files, f)
	}
	if err = rows.Err(); err != nil {
		return p, err
	}
	return p, nil
}

func (o *operation) wikiBacklinks(p wikiPage) ([]M, error) {
	out, err := o.rows(`select w.id,lt_dec(w.title) as title,w.updated_at
 from wiki_page_links l join wiki_pages w on w.id=l.page_id
 where w.deleted_at=0 and w.id!=? and w.content_format=1 and l.target_title=lt_link(?)
 order by w.updated_at desc,w.id limit 100`, p.ID, wikiText(p.Title))
	if err != nil {
		return nil, err
	}
	rows, err := o.tx.Query(`select id,lt_dec(title),updated_at,lt_dec(content) from wiki_pages
 where deleted_at=0 and id!=? and content_format=0 order by updated_at desc,id`, p.ID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	needle := "[[" + p.Title + "]]"
	n := 0
	for rows.Next() {
		var id, title, body string
		var updated int64
		if err = rows.Scan(&id, &title, &updated, &body); err != nil {
			return nil, err
		}
		if strings.Contains(body, needle) {
			out = append(out, M{"id": id, "title": title, "updated_at": updated})
			n++
			if n == 100 {
				break
			}
		}
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	slices.SortFunc(out, func(a, b M) int {
		if c := cmp.Compare(b["updated_at"].(int64), a["updated_at"].(int64)); c != 0 {
			return c
		}
		return strings.Compare(a["id"].(string), b["id"].(string))
	})
	return out[:min(100, len(out))], nil
}

func (o *operation) wikiHistory(id string) ([]M, error) {
	rows, err := o.rows(`select r.id,r.version,lt_dec(r.title) as title,lt_dec(r.content) as content,r.content_format,lt_dec(r.tags_json) as tags_json,lt_dec(r.summary) as summary,r.editor_id,u.display_name editor_name,r.created_at
 from wiki_revisions r join users u on u.id=r.editor_id where r.page_id=? order by version desc limit 100`, id)
	for _, r := range rows {
		r["tags"] = json.RawMessage(r["tags_json"].(string))
		delete(r, "tags_json")
	}
	return rows, err
}

func (o *operation) wikiParent(id, parent string) error {
	if parent == "" {
		return nil
	}
	// Include trashed ancestors: restoring one later must never close a cycle.
	var valid bool
	err := o.tx.QueryRow(`with recursive ancestors(id,parent_id) as (
 select id,parent_id from wiki_pages where id=? and deleted_at=0
 union select w.id,w.parent_id from wiki_pages w join ancestors a on w.id=a.parent_id)
 select exists(select 1 from ancestors) and not exists(select 1 from ancestors where id=?)`, parent, id).Scan(&valid)
	if err == nil && !valid {
		return invalid
	}
	return err
}

func (o *operation) removeWikiFiles(id, fid string) error {
	targets, err := o.rows("select id from file_infos where wiki_id=? and (?='' or id=?)", id, fid, fid)
	if err != nil {
		return err
	}
	ids := make([]string, 0, len(targets))
	for _, row := range targets {
		ids = append(ids, row["id"].(string))
	}
	if err = wikiDeleteGuard(o.tx, ids); err != nil {
		return err
	}
	return o.deleteWikiFileRows(id, fid)
}

// Only called after a same-transaction reference check, or when the whole
// owning page (including revisions) is being permanently purged.
func (o *operation) deleteWikiFileRows(id, fid string) error {
	rows, err := o.rows("delete from file_infos where wiki_id=? and (?='' or id=?) returning id", id, fid, fid)
	if err != nil {
		return err
	}
	if fid != "" && len(rows) == 0 {
		return missing
	}
	for _, r := range rows {
		o.eraseIDs = append(o.eraseIDs, r["id"].(string))
	}
	return nil
}

func (o *operation) wikiFiles(id string, add, remove []string) error {
	if len(add) > 100 {
		return invalid
	}
	for _, fid := range remove {
		if fid == "" {
			return invalid
		}
		var owned bool
		err := o.tx.QueryRow("select exists(select 1 from file_infos where id=? and wiki_id=?)", fid, id).Scan(&owned)
		if err != nil {
			return err
		}
		if !owned {
			return missing
		}
	}
	if err := wikiDeleteGuard(o.tx, remove); err != nil {
		return err
	}
	for _, fid := range remove {
		if fid == "" {
			return invalid
		}
		if err := o.deleteWikiFileRows(id, fid); err != nil {
			return err
		}
	}
	if len(add) == 0 {
		return nil
	}
	var count int
	if err := o.tx.QueryRow("select count(*) from file_infos where wiki_id=? and delete_at=0", id).Scan(&count); err != nil {
		return err
	}
	if count+len(add) > 100 {
		return problem{400, "첨부는 100개까지 가능합니다"}
	}
	for _, fid := range add {
		res, err := o.tx.Exec(`update file_infos set wiki_id=?,pending_scope='' where id=? and uploader_id=? and channel_id is null and post_id is null
   and schedule_id is null and wiki_id is null and memo_id is null and runbook_step_id is null and is_preserved=0 and delete_at=0 and pending_scope in ('','wiki')`, id, fid, o.user.Id)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return forbidden
		}
	}
	return nil
}

func wikiTags(input []string) ([]string, error) {
	if len(input) > 10 {
		return nil, invalid
	}
	tags := []string{}
	for _, t := range input {
		t = wikiText(t)
		if t == "" || utf8.RuneCountInString(t) > 30 {
			return nil, invalid
		}
		if !slices.Contains(tags, t) {
			tags = append(tags, t)
		}
	}
	return tags, nil
}

func (o *operation) saveWiki(p wikiPage, i wikiInput) error {
	return o.saveWikiContent(p, i, false)
}

// Copy inserts its attachment rows after the page FK exists; only that path
// defers ownership checks until all copied rows are staged in the same TX.
func (o *operation) saveWikiContent(p wikiPage, i wikiInput, deferFiles bool) error {
	create := p.Version == 0
	oldParent := p.Parent
	var err error
	p.Format, err = wikiFormat(i.Format, p.Format, i.Content != nil && *i.Content != p.Content)
	if err != nil {
		return err
	}
	p.Icon, err = wikiIconTarget(p, i.Icon, i.BaseIcon, create)
	if err != nil {
		return err
	}
	if i.Parent != nil {
		if err := o.wikiParent(p.ID, *i.Parent); err != nil {
			return err
		}
		p.Parent = *i.Parent
	}
	// Subtree copies already assign each sibling's order explicitly.
	if create && !deferFiles || !create && p.Parent != oldParent {
		p.Sort, err = o.wikiEnd(p.Parent)
		if err != nil {
			return err
		}
	}
	if i.Title != nil {
		p.Title = wikiText(*i.Title)
	}
	if i.Content != nil {
		p.Content = *i.Content
	}
	if i.Tags != nil {
		var err error
		if p.Tags, err = wikiTags(*i.Tags); err != nil {
			return err
		}
	}
	summary := wikiText(i.Summary)
	if p.Title == "" || utf8.RuneCountInString(p.Title) > 200 || len(p.Content) > 200000 || utf8.RuneCountInString(summary) > 200 {
		return invalid
	}
	doc, err := parseLT(p.Content, p.Format)
	if err != nil {
		return err
	}
	p.Search = ""
	if p.Format == 1 {
		p.Search = doc.search
	}
	if len(wikiBodyFileIDs(doc)) > 100 {
		return invalid
	}
	tags, err := json.Marshal(p.Tags)
	if err != nil {
		return err
	}
	now := time.Now().UnixMilli()
	uid := o.user.Id
	p.Version++
	if create {
		if len(i.Add)+len(i.Remove) != 0 {
			return invalid
		}
		i.Add = i.Files
		_, err = o.tx.Exec(`insert into wiki_pages(id,parent_id,title,content,tags_json,created_by,updated_by,created_at,updated_at,sort_order,icon,content_format,search_text)
  values(?,nullif(?,''),lt_enc(?),lt_enc(?),lt_enc(?),?,?,?,?,?,?,?,lt_enc(?))`, p.ID, p.Parent, p.Title, p.Content, string(tags), uid, uid, now, now, p.Sort, p.Icon, p.Format, p.Search)
	} else {
		if len(i.Files) != 0 {
			return invalid
		}
		_, err = o.tx.Exec(`update wiki_pages set parent_id=nullif(?,''),title=lt_enc(?),content=lt_enc(?),tags_json=lt_enc(?),version=?,updated_by=?,updated_at=?,icon=?,content_format=?,search_text=lt_enc(?),sort_order=? where id=?`,
			p.Parent, p.Title, p.Content, string(tags), p.Version, uid, now, p.Icon, p.Format, p.Search, p.Sort, p.ID)
	}
	if err != nil {
		return err
	}
	if err = o.wikiFiles(p.ID, i.Add, i.Remove); err != nil {
		return err
	}
	if !deferFiles {
		if err = wikiValidateBodyFiles(o.tx, p.ID, doc); err != nil {
			return err
		}
	}
	if err = wikiStoreLinks(o.tx, p.ID, doc); err != nil {
		return err
	}
	_, err = o.tx.Exec(`insert into wiki_revisions(id,page_id,version,title,content,tags_json,summary,editor_id,created_at,content_format)
 values(?,?,?,lt_enc(?),lt_enc(?),lt_enc(?),lt_enc(?),?,?,?)`, uuid.NewString(), p.ID, p.Version, p.Title, p.Content, string(tags), summary, uid, now, p.Format)
	return err
}

func (o *operation) restoreWikiVersion(p wikiPage, raw string, allowMissing bool) error {
	v, err := strconv.Atoi(raw)
	if err != nil || v < 1 {
		return invalid
	}
	var tags string
	err = o.tx.QueryRow("select lt_dec(title),lt_dec(content),lt_dec(tags_json),content_format from wiki_revisions where page_id=? and version=?", p.ID, v).Scan(&p.Title, &p.Content, &tags, &p.Format)
	if errors.Is(err, sql.ErrNoRows) {
		return missing
	}
	if err != nil {
		return err
	}
	if err = json.Unmarshal([]byte(tags), &p.Tags); err != nil {
		return err
	}
	doc, err := parseLT(p.Content, p.Format)
	if err != nil {
		return err
	}
	missingIDs, err := wikiMissingBodyFiles(o.tx, p.ID, doc)
	if err != nil {
		return err
	}
	if len(missingIDs) > 0 {
		if !allowMissing {
			return wikiConflict{wikiMissingMessage, M{"missing_file_ids": missingIDs}}
		}
		p.Content = rewriteLTFiles(p.Content, doc, func(img ltFileRef) (string, bool) {
			if slices.Contains(missingIDs, img.id) {
				return wikiFilePlaceholder(img.placeholderPrefix("삭제된 이미지", "삭제된 첨부"), img.caption), true
			}
			return "", false
		})
	}
	return o.saveWiki(p, wikiInput{Summary: fmt.Sprintf("v%d 버전에서 복원", v)})
}

type wikiRequest struct {
	*operation
	changed bool
	share   string
	copies  map[string]string
}

var wikiMarkup = strings.NewReplacer("#", "", "*", "", "`", "", "~~", "", "[[", "", "]]", "")

func (o *wikiRequest) saved(id string) (any, error) {
	p, err := o.wikiItem(id)
	if err != nil {
		return nil, err
	}
	o.changed = true
	return o.wikiDetail(p)
}

func (o *wikiRequest) run(r *http.Request, parts []string, i wikiInput) (any, error) {
	if len(parts) < 2 || parts[1] != "pages" {
		return nil, missing
	}
	if len(parts) == 2 {
		switch r.Method {
		case "GET":
			return o.wikiList(r)
		case "POST":
			p := wikiPage{wikiSummary: wikiSummary{ID: uuid.NewString(), Tags: []string{}}}
			if err := o.saveWiki(p, i); err != nil {
				return nil, err
			}
			return o.saved(p.ID)
		default:
			return nil, missing
		}
	}
	id := parts[2]
	p, err := o.wikiItem(id)
	if err != nil {
		return nil, err
	}
	manager := p.managedBy(o.user)
	action := r.Method
	if len(parts) > 3 {
		action += " " + parts[3]
	}
	switch {
	case len(parts) == 3 && action == "GET":
		return o.wikiDetail(p)
	case len(parts) == 4 && action == "GET subtree":
		return o.wikiExportTree(p, true)
	case len(parts) == 4 && action == "GET revisions":
		return o.wikiHistory(id)
	case len(parts) == 3 && action == "DELETE":
		if !manager {
			return nil, forbidden
		}
		if r.URL.Query().Get("purge") == "1" {
			if err = o.deleteWikiFileRows(id, ""); err != nil {
				return nil, err
			}
			_, err = o.tx.Exec("delete from wiki_pages where id=?", id)
		} else {
			if p.Deleted != 0 {
				return nil, invalid
			}
			_, err = o.tx.Exec("update wiki_pages set deleted_at=?,deleted_by=? where id=?", time.Now().UnixMilli(), o.user.Id, id)
		}
	case len(parts) == 4 && action == "POST restore":
		if !manager {
			return nil, forbidden
		}
		if p.Deleted == 0 {
			return nil, invalid
		}
		_, err = o.tx.Exec(`update wiki_pages set deleted_at=0,deleted_by=null,
  parent_id=(select id from wiki_pages where id=? and deleted_at=0) where id=?`, p.Parent, id)
		if err != nil {
			return nil, err
		}
		return o.saved(id)
	case p.Deleted != 0:
		return nil, missing
	case len(parts) == 4 && action == "POST lock":
		if !manager {
			return nil, forbidden
		}
		if i.Locked == nil {
			return nil, invalid
		}
		_, err = o.tx.Exec("update wiki_pages set is_locked=?,locked_by=case when ? then ? end where id=?", *i.Locked, *i.Locked, o.user.Id, id)
		o.changed = true
		return M{"ok": true, "is_locked": *i.Locked}, err
	case len(parts) == 4 && action == "POST star":
		if i.Starred == nil {
			return nil, invalid
		}
		if *i.Starred {
			_, err = o.tx.Exec("insert into wiki_stars(user_id,page_id,created_at) values(?,?,?) on conflict do nothing", o.user.Id, id, time.Now().UnixMilli())
		} else {
			_, err = o.tx.Exec("delete from wiki_stars where user_id=? and page_id=?", o.user.Id, id)
		}
		return M{"ok": true, "starred": *i.Starred}, err
	case len(parts) == 4 && action == "POST share":
		var member bool
		if err = o.tx.QueryRow("select exists(select 1 from channel_members where channel_id=? and user_id=?)", i.Channel, o.user.Id).Scan(&member); err != nil {
			return nil, err
		}
		if !member {
			return nil, forbidden
		}
		message := "📘 [공용 위키] " + p.Title
		if len(p.Tags) != 0 {
			message += "\n태그: " + strings.Join(p.Tags, ", ")
		}
		body := wikiMarkup.Replace(p.Content)
		if p.Format == 1 {
			body = p.Search
		}
		if excerpt := wikiExcerpt(body, 0); excerpt != "" {
			message += "\n" + excerpt
		}
		o.input = input{RequestID: uuid.NewString(), Message: message}
		_, err = (conversation{operation: o.operation, id: i.Channel}).send()
		o.share = i.Channel
		return M{"ok": true}, err
	case p.Locked && !manager:
		return nil, forbidden
	case len(parts) == 3 && action == "PATCH":
		if i.Base != p.Version && !i.Force {
			return M{"current_version": p.Version, "updated_by": p.EditorName}, problem{409, "다른 사용자가 먼저 문서를 수정했습니다."}
		}
		format, err := wikiFormat(i.Format, p.Format, i.Content != nil && *i.Content != p.Content)
		if err != nil {
			return nil, err
		}
		if wikiOnlyIcon(p, i, format) {
			return o.changeWikiIcon("POST", id, wikiIconInput{Icon: i.Icon, BaseIcon: i.BaseIcon})
		}
		if err = o.saveWiki(p, i); err != nil {
			return nil, err
		}
		return o.saved(id)
	case len(parts) == 6 && action == "POST revisions" && parts[5] == "restore":
		if err = o.restoreWikiVersion(p, parts[4], i.AllowMissingImages); err != nil {
			return nil, err
		}
		return o.saved(id)
	case action == "DELETE files" && (len(parts) == 4 || len(parts) == 5 && parts[4] != ""):
		fid := ""
		if len(parts) == 5 {
			fid = parts[4]
		}
		err = o.removeWikiFiles(id, fid)
	default:
		return nil, missing
	}
	o.changed = true
	return M{"ok": true}, err
}

func (o *wikiRequest) begin(ctx context.Context, db *sql.DB) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	o.tx = tx
	// Refresh role and session after waiting for the writer lock.
	err = tx.QueryRow(`select u.role from users u join sessions s on s.user_id=u.id where u.id=? and s.token_hash=?
 and s.expires_at>unixepoch() and u.is_active=1 and u.must_change_password=0`, o.user.Id, o.key).Scan(&o.user.Role)
	if errors.Is(err, sql.ErrNoRows) {
		return forbidden
	}
	return err
}

func (a *app) wiki(w http.ResponseWriter, r *http.Request, parts []string, user account, key string, body any) {
	if r.Method == "GET" && len(parts) == 4 && parts[1] == "pages" && parts[3] == "subtree" {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
	}
	o := wikiRequest{operation: &operation{user: user, key: key}}
	var result any
	err := o.begin(r.Context(), a.db)
	if o.tx != nil {
		// File staging can replace the transaction.
		defer func() { o.tx.Rollback() }()
	}
	if err == nil {
		switch i := body.(type) {
		case *wikiTemplateInput:
			result, err = o.templates(r.Method, parts, *i)
		case *wikiOrderInput:
			result, err = o.reorderWiki(r.Method, *i)
		case *wikiMoveInput:
			result, err = o.moveWiki(r.Method, parts[2], *i)
		case *wikiCopyInput:
			if r.Method != "POST" {
				err = missing
				break
			}
			if i.Files {
				_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(2 * time.Hour))
			}
			result, err = o.copyWiki(r.Context(), a, parts[2], *i)
		case *wikiIconInput:
			result, err = o.changeWikiIcon(r.Method, parts[2], *i)
		case *wikiInput:
			result, err = o.run(r, parts, *i)
		}
	}
	if err == nil {
		err = o.tx.Commit()
	}
	if err != nil {
		if o.tx != nil {
			o.tx.Rollback()
		}
		for _, id := range o.copies {
			_ = a.erase(id)
		}
		if writeWikiConflict(w, err) {
			return
		}
		var p problem
		if errors.As(err, &p) {
			if details, ok := result.(M); ok && p.code == 409 {
				details["error"] = p.text
				reply(w, p.code, details)
			} else {
				reject(w, p.code, p.text)
			}
		} else {
			reject(w, 500, "위키 처리에 실패했습니다")
		}
		return
	}
	for _, id := range o.eraseIDs {
		_ = a.erase(id)
	}
	if o.changed {
		a.signalWiki()
	}
	if o.share != "" {
		a.notifyChannel(o.share)
	}
	reply(w, 200, result)
}
