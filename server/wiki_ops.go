package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"slices"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
)

type wikiTemplateInput struct {
	Name        *string         `json:"name"`
	Description *string         `json:"description"`
	Title       *string         `json:"title_template"`
	Content     *string         `json:"content"`
	Tags        *[]string       `json:"tags"`
	Format      json.RawMessage `json:"content_format"`
}
type wikiOrderInput struct {
	Parent string   `json:"parent_id"`
	IDs    []string `json:"ordered_ids"`
}
type wikiMoveInput struct {
	Parent *string `json:"parent_id"`
}
type wikiCopyInput struct {
	Parent   string `json:"parent_id"`
	Title    string `json:"title"`
	Files    bool   `json:"copy_files"`
	Children bool   `json:"copy_children"`
}

// Keep DisallowUnknownFields specific to the operation being requested.
func wikiPayload(parts []string) any {
	if len(parts) >= 2 && parts[1] == "templates" {
		return &wikiTemplateInput{}
	}
	if len(parts) >= 3 && parts[1] == "pages" {
		if len(parts) == 3 && parts[2] == "reorder" {
			return &wikiOrderInput{}
		}
		if len(parts) == 4 {
			switch parts[3] {
			case "move":
				return &wikiMoveInput{}
			case "copy":
				return &wikiCopyInput{}
			case "icon":
				return &wikiIconInput{}
			}
		}
	}
	return &wikiInput{}
}

type wikiTemplate struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Title       string   `json:"title_template"`
	Content     string   `json:"content"`
	Tags        []string `json:"tags"`
	Author      string   `json:"created_by"`
	AuthorName  string   `json:"author_name"`
	Editor      string   `json:"updated_by"`
	EditorName  string   `json:"editor_name"`
	Created     int64    `json:"created_at"`
	Updated     int64    `json:"updated_at"`
	Format      int      `json:"content_format"`
}

const templateSelect = `select t.id,lt_dec(t.name),lt_dec(t.description),lt_dec(t.title_template),lt_dec(t.content),lt_dec(t.tags_json),
 t.created_by,a.display_name,t.updated_by,e.display_name,t.created_at,t.updated_at,t.content_format
 from wiki_templates t join users a on a.id=t.created_by join users e on e.id=t.updated_by`

func scanTemplate(row calendarScanner) (wikiTemplate, error) {
	var t wikiTemplate
	var tags string
	err := row.Scan(&t.ID, &t.Name, &t.Description, &t.Title, &t.Content, &tags, &t.Author, &t.AuthorName, &t.Editor, &t.EditorName, &t.Created, &t.Updated, &t.Format)
	if errors.Is(err, sql.ErrNoRows) {
		return t, missing
	}
	if err == nil {
		err = json.Unmarshal([]byte(tags), &t.Tags)
	}
	return t, err
}

func (o *wikiRequest) templates(method string, parts []string, i wikiTemplateInput) (any, error) {
	if len(parts) == 2 && method == "GET" {
		rows, err := o.tx.Query(templateSelect + " order by t.updated_at desc,t.id")
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		list := []wikiTemplate{}
		for rows.Next() {
			t, err := scanTemplate(rows)
			if err != nil {
				return nil, err
			}
			list = append(list, t)
		}
		return list, rows.Err()
	}
	var t wikiTemplate
	var err error
	switch {
	case len(parts) == 2 && method == "POST":
		t.ID = uuid.NewString()
		t.Tags = []string{}
	case len(parts) == 3 && (method == "PATCH" || method == "DELETE"):
		t, err = scanTemplate(o.tx.QueryRow(templateSelect+" where t.id=?", parts[2]))
		if err != nil {
			return nil, err
		}
		if t.Author != o.user.Id && o.user.Role != "admin" {
			return nil, forbidden
		}
		if method == "DELETE" {
			_, err = o.tx.Exec("delete from wiki_templates where id=?", t.ID)
			o.changed = true
			return M{"ok": true}, err
		}
	default:
		return nil, missing
	}
	if i.Name != nil {
		t.Name = wikiText(*i.Name)
	}
	if i.Description != nil {
		t.Description = wikiText(*i.Description)
	}
	if i.Title != nil {
		t.Title = wikiText(*i.Title)
	}
	t.Format, err = wikiFormat(i.Format, t.Format, i.Content != nil && *i.Content != t.Content)
	if err != nil {
		return nil, err
	}
	if i.Content != nil {
		t.Content = *i.Content
	}
	if i.Tags != nil {
		if t.Tags, err = wikiTags(*i.Tags); err != nil {
			return nil, err
		}
	}
	if t.Name == "" || utf8.RuneCountInString(t.Name) > 80 || utf8.RuneCountInString(t.Description) > 200 ||
		utf8.RuneCountInString(t.Title) > 200 || len(t.Content) > 200000 {
		return nil, invalid
	}
	doc, err := parseLT(t.Content, t.Format)
	if err != nil {
		return nil, err
	}
	if len(doc.files) > 0 {
		return nil, problem{400, "템플릿에는 본문 이미지나 첨부 링크를 포함할 수 없습니다."}
	}
	tags, err := json.Marshal(t.Tags)
	if err != nil {
		return nil, err
	}
	now := time.Now().UnixMilli()
	if method == "POST" {
		_, err = o.tx.Exec(`insert into wiki_templates(id,name,description,title_template,content,tags_json,created_by,updated_by,created_at,updated_at,content_format)
        values(?,lt_enc(?),lt_enc(?),lt_enc(?),lt_enc(?),lt_enc(?),?,?,?,?,?)`, t.ID, t.Name, t.Description, t.Title, t.Content, string(tags), o.user.Id, o.user.Id, now, now, t.Format)
	} else {
		_, err = o.tx.Exec(`update wiki_templates set name=lt_enc(?),description=lt_enc(?),title_template=lt_enc(?),content=lt_enc(?),tags_json=lt_enc(?),updated_by=?,updated_at=?,content_format=? where id=?`,
			t.Name, t.Description, t.Title, t.Content, string(tags), o.user.Id, now, t.Format, t.ID)
	}
	if err != nil {
		return nil, err
	}
	o.changed = true
	return scanTemplate(o.tx.QueryRow(templateSelect+" where t.id=?", t.ID))
}

func (o *wikiRequest) reorderWiki(method string, i wikiOrderInput) (any, error) {
	if method != "POST" {
		return nil, missing
	}
	if len(i.IDs) == 0 || len(i.IDs) > 1000 {
		return nil, invalid
	}
	ranks := make(map[string]int, len(i.IDs))
	for n, id := range i.IDs {
		if _, dup := ranks[id]; dup {
			return nil, invalid
		}
		ranks[id] = n
	}
	rows, err := o.tx.Query(`select id,sort_order from wiki_pages where parent_id is nullif(?,'') and deleted_at=0
        order by sort_order,updated_at desc,id`, i.Parent)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	// Unlisted siblings (e.g. newly added pages) follow the requested set in display order.
	changes := map[string]int{}
	matched, next := 0, len(i.IDs)
	for rows.Next() {
		var id string
		var old int
		if err = rows.Scan(&id, &old); err != nil {
			return nil, err
		}
		rank, ok := ranks[id]
		if ok {
			matched++
		} else {
			rank = next
			next++
		}
		if rank != old {
			changes[id] = rank
		}
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	if matched != len(i.IDs) {
		return nil, invalid
	}
	stmt, err := o.tx.Prepare("update wiki_pages set sort_order=? where id=?")
	if err != nil {
		return nil, err
	}
	defer stmt.Close()
	for id, n := range changes {
		if _, err = stmt.Exec(n, id); err != nil {
			return nil, err
		}
	}
	o.changed = true
	return M{"ok": true}, nil
}

func (o *operation) wikiEnd(parent string) (int, error) {
	var next int
	err := o.tx.QueryRow("select coalesce(max(sort_order),-1)+1 from wiki_pages where parent_id is nullif(?,'') and deleted_at=0", parent).Scan(&next)
	return next, err
}

func (o *wikiRequest) moveWiki(method, id string, i wikiMoveInput) (any, error) {
	if method != "POST" {
		return nil, missing
	}
	if i.Parent == nil {
		return nil, invalid
	}
	p, err := o.wikiItem(id)
	if err != nil {
		return nil, err
	}
	if p.Deleted != 0 {
		return nil, missing
	}
	if p.Locked && !p.managedBy(o.user) {
		return nil, forbidden
	}
	if err = o.wikiParent(id, *i.Parent); err != nil {
		return nil, err
	}
	next, err := o.wikiEnd(*i.Parent)
	if err != nil {
		return nil, err
	}
	_, err = o.tx.Exec("update wiki_pages set parent_id=nullif(?,''),sort_order=?,updated_at=? where id=?", *i.Parent, next, time.Now().UnixMilli(), id)
	if err != nil {
		return nil, err
	}
	return o.saved(id)
}

const wikiCopyLimit = 100

type wikiCopyNode struct {
	id, parent string
	version    int
}
type wikiCopyFile struct {
	page, id string
	preview  bool
	size     int64
}
type wikiSnapshot struct {
	pages []wikiCopyNode
	files []wikiCopyFile
}

// Bound both the traversal and its result, even for a parent with thousands of children.
// Parents precede their children. Never traverse newly inserted copies.
func (o *wikiRequest) snapshotWiki(id string, i wikiCopyInput) (wikiSnapshot, error) {
	var s wikiSnapshot
	if err := o.wikiParent("", i.Parent); err != nil {
		return s, err
	}
	var root wikiCopyNode
	err := o.tx.QueryRow("select id,coalesce(parent_id,''),version from wiki_pages where id=? and deleted_at=0", id).Scan(&root.id, &root.parent, &root.version)
	if errors.Is(err, sql.ErrNoRows) {
		return s, missing
	}
	if err != nil {
		return s, err
	}
	s.pages = append(s.pages, root)
	for n := 0; i.Children && n < len(s.pages); n++ {
		parent := s.pages[n].id
		rows, err := o.tx.Query(`select id,version from wiki_pages where parent_id=? and deleted_at=0
        order by sort_order,updated_at desc,id limit ?`, parent, wikiCopyLimit+1-len(s.pages))
		if err != nil {
			return s, err
		}
		for rows.Next() {
			p := wikiCopyNode{parent: parent}
			if err = rows.Scan(&p.id, &p.version); err != nil {
				rows.Close()
				return s, err
			}
			s.pages = append(s.pages, p)
		}
		if err = rows.Err(); err != nil {
			return s, err
		}
		if len(s.pages) > wikiCopyLimit {
			return s, problem{400, "한 번에 최대 100개 문서까지 복사할 수 있습니다"}
		}
	}
	if i.Files {
		for _, p := range s.pages {
			rows, err := o.tx.Query("select id,preview_path!='',size_bytes from file_infos where wiki_id=? and delete_at=0 order by id", p.id)
			if err != nil {
				return s, err
			}
			for rows.Next() {
				f := wikiCopyFile{page: p.id}
				if err = rows.Scan(&f.id, &f.preview, &f.size); err != nil {
					rows.Close()
					return s, err
				}
				s.files = append(s.files, f)
			}
			if err = rows.Err(); err != nil {
				return s, err
			}
		}
	}
	return s, nil
}

func (o *wikiRequest) stageWikiFiles(ctx context.Context, a *app, files []wikiCopyFile) error {
	// Calendar and wiki share the same two disk I/O slots.
	select {
	case calendarCopySlots <- struct{}{}:
		defer func() { <-calendarCopySlots }()
	default:
		return problem{429, "잠시 후 다시 복사하세요"}
	}
	if err := o.tx.Rollback(); err != nil {
		return err
	}
	o.copies = make(map[string]string, len(files))
	path := func(folder, id string) string { return filepath.Join(a.dir, folder, id) }
	for _, f := range files {
		if uuid.Validate(f.id) != nil {
			return invalid
		}
		next := uuid.NewString()
		o.copies[f.id] = next
		if err := a.copyCalendarPath(ctx, path("files", f.id), path("files", next)); err != nil {
			return err
		}
		if f.preview {
			if err := a.copyCalendarPath(ctx, path("thumbs", f.id+".jpg"), path("thumbs", next+".jpg")); err != nil {
				return err
			}
		}
	}
	return o.begin(ctx, a.db)
}

func (o *wikiRequest) copyWiki(ctx context.Context, a *app, id string, i wikiCopyInput) (any, error) {
	title := wikiText(i.Title)
	if utf8.RuneCountInString(title) > 200 {
		return nil, invalid
	}
	s, err := o.snapshotWiki(id, i)
	if err != nil {
		return nil, err
	}
	if len(s.files) > 0 {
		if err = o.stageWikiFiles(ctx, a, s.files); err != nil {
			return nil, err
		}
		current, err := o.snapshotWiki(id, i)
		if err != nil {
			return nil, err
		}
		if !slices.Equal(s.pages, current.pages) || !slices.Equal(s.files, current.files) {
			return nil, problem{409, "원본 문서 또는 첨부가 변경되었습니다. 다시 복사하세요"}
		}
	}
	next, err := o.wikiEnd(i.Parent)
	if err != nil {
		return nil, err
	}
	ids := make(map[string]string, len(s.pages))
	childCount := map[string]int{}
	copyDocs := map[string]ltDocument{}
	fileOwners := map[string]string{}
	for _, f := range s.files {
		fileOwners[f.id] = f.page
	}
	for n, node := range s.pages {
		p, err := o.wikiItem(node.id)
		if err != nil {
			return nil, err
		}
		p.ID = uuid.NewString()
		ids[node.id] = p.ID
		p.Version = 0 // saveWiki creates an unlocked page and its v1 revision.
		doc, err := parseLT(p.Content, p.Format)
		if err != nil {
			return nil, err
		}
		if i.Files {
			for _, image := range doc.files {
				if fileOwners[image.id] != node.id || o.copies[image.id] == "" {
					return nil, problem{409, "원본 문서 또는 첨부가 변경되었습니다. 다시 복사하세요"}
				}
			}
			p.Content = rewriteLTFiles(p.Content, doc, func(image ltFileRef) (string, bool) { return o.copies[image.id], false })
		} else {
			p.Content = rewriteLTFiles(p.Content, doc, func(image ltFileRef) (string, bool) {
				caption := image.caption
				if wikiText(caption) == "" {
					_ = o.tx.QueryRow("select lt_dec(original_name_nfc) from file_infos where id=? and wiki_id=?", image.id, node.id).Scan(&caption)
				}
				return wikiFilePlaceholder(image.placeholderPrefix("이미지 제외", "첨부 제외"), caption), true
			})
		}
		copyDocs[p.ID], err = parseLT(p.Content, p.Format)
		if err != nil {
			return nil, err
		}
		if n == 0 {
			p.Parent, p.Sort = i.Parent, next
			if title == "" {
				const suffix = " (복사본)"
				runes := []rune(p.Title)
				title = string(runes[:min(len(runes), 200-utf8.RuneCountInString(suffix))]) + suffix
			}
			p.Title = title
		} else {
			p.Parent = ids[node.parent]
			p.Sort = childCount[node.parent]
			childCount[node.parent]++
		}
		if err = o.saveWikiContent(p, wikiInput{}, true); err != nil {
			return nil, err
		}
	}
	now := time.Now().UnixMilli()
	for _, f := range s.files {
		fid := o.copies[f.id]
		res, err := o.tx.Exec(`insert into file_infos(id,uploader_id,wiki_id,original_name_nfc,mime_type,size_bytes,storage_path,preview_path,width,height,created_at)
        select ?,?,?,lt_enc(lt_dec(original_name_nfc)),mime_type,size_bytes,?,case when preview_path='' then '' else ? end,width,height,?
        from file_infos where id=? and wiki_id=? and delete_at=0`, fid, o.user.Id, ids[f.page], fid, fid+".jpg", now, f.id, f.page)
		if err != nil {
			return nil, err
		}
		if n, err := res.RowsAffected(); err != nil {
			return nil, err
		} else if n != 1 {
			return nil, invalid
		}
	}
	for id, doc := range copyDocs {
		if err = wikiValidateBodyFiles(o.tx, id, doc); err != nil {
			return nil, err
		}
	}
	return o.saved(ids[id])
}
