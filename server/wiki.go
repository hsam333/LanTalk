package main

import (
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
	Parent  *string   `json:"parent_id"`
	Title   *string   `json:"title"`
	Content *string   `json:"content"`
	Tags    *[]string `json:"tags"`
	Summary string    `json:"summary"`
	Base    int       `json:"base_version"`
	Force   bool      `json:"force"`
	Files   []string  `json:"file_ids"`
	Add     []string  `json:"add_file_ids"`
	Remove  []string  `json:"remove_file_ids"`
	Locked  *bool     `json:"locked"`
	Starred *bool     `json:"starred"`
	Channel string    `json:"channel_id"`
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
}
type wikiPage struct {
	wikiSummary
	Content   string         `json:"content"`
	Files     []scheduleFile `json:"files"`
	Backlinks []M            `json:"backlinks"`
}

const wikiSelect = `select w.id,coalesce(w.parent_id,''),w.title,w.tags_json,w.sort_order,w.version,
 w.is_locked,coalesce(w.locked_by,''),w.created_by,a.display_name,w.updated_by,e.display_name,
 w.created_at,w.updated_at,w.deleted_at,s.page_id is not null,`
const wikiFrom = ` from wiki_pages w join users a on a.id=w.created_by join users e on e.id=w.updated_by
 left join wiki_stars s on s.page_id=w.id and s.user_id=? where `

func scanWiki(row calendarScanner) (wikiPage, error) {
	var p wikiPage
	var tags string
	err := row.Scan(&p.ID, &p.Parent, &p.Title, &tags, &p.Sort, &p.Version, &p.Locked, &p.Locker, &p.Author, &p.AuthorName,
		&p.Editor, &p.EditorName, &p.Created, &p.Updated, &p.Deleted, &p.Starred, &p.Content)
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
	body := "substr(w.content,1,120)"
	if q != "" {
		body = "w.content"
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
	rows, err := o.tx.Query(wikiSelect+body+wikiFrom+filter+" order by "+order, o.user.Id)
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
	p, err := scanWiki(o.tx.QueryRow(wikiSelect+"w.content"+wikiFrom+"w.id=?", o.user.Id, id))
	if errors.Is(err, sql.ErrNoRows) {
		return p, missing
	}
	if err == nil && p.Deleted != 0 && !p.managedBy(o.user) {
		return p, forbidden
	}
	p.Snippet = wikiExcerpt(p.Content, 0)
	return p, err
}
func (p wikiPage) managedBy(u account) bool { return u.Id == p.Author || u.Role == "admin" }

func (o *operation) wikiDetail(p wikiPage) (wikiPage, error) {
	rows, err := o.tx.Query(`select id,case when delete_at=0 then original_name_nfc else '' end,size_bytes,preview_path!='',delete_at>0
 from file_infos where wiki_id=? order by created_at,id`, p.ID)
	if err != nil {
		return p, err
	}
	defer rows.Close()
	p.Files = []scheduleFile{}
	for rows.Next() {
		var f scheduleFile
		if err = rows.Scan(&f.ID, &f.Name, &f.Size, &f.Preview, &f.Deleted); err != nil {
			return p, err
		}
		p.Files = append(p.Files, f)
	}
	if err = rows.Err(); err != nil {
		return p, err
	}
	p.Backlinks, err = o.rows(`select id,title,updated_at from wiki_pages where deleted_at=0 and id!=?
 and instr(content,?)>0 order by updated_at desc,id limit 100`, p.ID, "[["+p.Title+"]]")
	if p.Backlinks == nil {
		p.Backlinks = []M{}
	}
	return p, err
}

func (o *operation) wikiHistory(id string) ([]M, error) {
	rows, err := o.rows(`select r.id,r.version,r.title,r.content,r.tags_json,r.summary,r.editor_id,u.display_name editor_name,r.created_at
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
		if err := o.removeWikiFiles(id, fid); err != nil {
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
		res, err := o.tx.Exec(`update file_infos set wiki_id=? where id=? and uploader_id=? and channel_id is null and post_id is null
   and schedule_id is null and wiki_id is null and is_preserved=0 and delete_at=0`, id, fid, o.user.Id)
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
	create := p.Version == 0
	if i.Parent != nil {
		if err := o.wikiParent(p.ID, *i.Parent); err != nil {
			return err
		}
		p.Parent = *i.Parent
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
		_, err = o.tx.Exec(`insert into wiki_pages(id,parent_id,title,content,tags_json,created_by,updated_by,created_at,updated_at,sort_order)
  values(?,nullif(?,''),?,?,?,?,?,?,?,?)`, p.ID, p.Parent, p.Title, p.Content, string(tags), uid, uid, now, now, p.Sort)
	} else {
		if len(i.Files) != 0 {
			return invalid
		}
		_, err = o.tx.Exec(`update wiki_pages set parent_id=nullif(?,''),title=?,content=?,tags_json=?,version=?,updated_by=?,updated_at=? where id=?`,
			p.Parent, p.Title, p.Content, string(tags), p.Version, uid, now, p.ID)
	}
	if err != nil {
		return err
	}
	if err = o.wikiFiles(p.ID, i.Add, i.Remove); err != nil {
		return err
	}
	_, err = o.tx.Exec(`insert into wiki_revisions(id,page_id,version,title,content,tags_json,summary,editor_id,created_at)
 values(?,?,?,?,?,?,?,?,?)`, uuid.NewString(), p.ID, p.Version, p.Title, p.Content, string(tags), summary, uid, now)
	return err
}

func (o *operation) restoreWikiVersion(p wikiPage, raw string) error {
	v, err := strconv.Atoi(raw)
	if err != nil || v < 1 {
		return invalid
	}
	var tags string
	err = o.tx.QueryRow("select title,content,tags_json from wiki_revisions where page_id=? and version=?", p.ID, v).Scan(&p.Title, &p.Content, &tags)
	if errors.Is(err, sql.ErrNoRows) {
		return missing
	}
	if err != nil {
		return err
	}
	if err = json.Unmarshal([]byte(tags), &p.Tags); err != nil {
		return err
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
	case len(parts) == 4 && action == "GET revisions":
		return o.wikiHistory(id)
	case len(parts) == 3 && action == "DELETE":
		if !manager {
			return nil, forbidden
		}
		if r.URL.Query().Get("purge") == "1" {
			if err = o.removeWikiFiles(id, ""); err != nil {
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
		if excerpt := wikiExcerpt(wikiMarkup.Replace(p.Content), 0); excerpt != "" {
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
		if err = o.saveWiki(p, i); err != nil {
			return nil, err
		}
		return o.saved(id)
	case len(parts) == 6 && action == "POST revisions" && parts[5] == "restore":
		if err = o.restoreWikiVersion(p, parts[4]); err != nil {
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
