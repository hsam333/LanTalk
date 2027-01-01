package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
)

type memoItem struct {
	Text string `json:"text"`
	Done bool   `json:"done"`
}

// Apply the same strict object rules to nested checklist entries.
func (i *memoItem) UnmarshalJSON(raw []byte) error {
	type fields memoItem
	return (&teamJSON{target: (*fields)(i)}).UnmarshalJSON(raw)
}

type memoFields struct {
	Title   *string     `json:"title"`
	Content *string     `json:"content"`
	Items   *[]memoItem `json:"items"`
	Pinned  *bool       `json:"is_pinned"`
}
type memoCreate struct {
	memoFields
	Kind  *string  `json:"kind"`
	Files []string `json:"file_ids"`
}
type memoPatch struct {
	memoFields
	Add    []string `json:"add_file_ids"`
	Remove []string `json:"remove_file_ids"`
}
type memoFile struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Size    int64  `json:"size"`
	Preview bool   `json:"preview"`
	Deleted bool   `json:"deleted"`
}
type memo struct {
	ID      string     `json:"id"`
	Kind    string     `json:"kind"`
	Title   string     `json:"title"`
	Content string     `json:"content"`
	Items   []memoItem `json:"items"`
	Pinned  bool       `json:"is_pinned"`
	Files   []memoFile `json:"files"`
	Created int64      `json:"created_at"`
	Updated int64      `json:"updated_at"`
}

func (o *teamOp) vaultRequest(r *http.Request, p []string, body any) (any, error) {
	if len(p) == 1 && r.Method == "GET" {
		if p[0] == "bookmarks" {
			return o.bookmarks()
		}
		q := r.URL.Query()
		return o.memos("", q.Get("kind"), fileSearchText(strings.TrimSpace(q.Get("q"))))
	}
	switch v := body.(type) {
	case *memoCreate:
		kind := "note"
		if v.Kind != nil {
			kind = *v.Kind
		}
		if !memoKind(kind) {
			return nil, invalid
		}
		return o.saveMemo("", kind, v.memoFields, v.Files, nil)
	case *memoPatch:
		return o.saveMemo(p[1], "", v.memoFields, v.Add, v.Remove)
	case *bookmarkInput:
		return o.saveBookmark(v)
	}
	if len(p) != 2 || r.Method != "DELETE" {
		return nil, missing
	}
	var id string
	if p[0] == "bookmarks" {
		err := o.tx.QueryRow("delete from personal_bookmarks where id=? and user_id=? returning id", p[1], o.user.Id).Scan(&id)
		return M{"ok": true}, err
	}
	// Claim owned attachments before ON DELETE SET NULL loses the association.
	rows, err := o.rows(`delete from file_infos where memo_id=? and exists
 (select 1 from personal_memos where id=memo_id and user_id=?) returning id`, p[1], o.user.Id)
	if err != nil {
		return nil, err
	}
	for _, row := range rows {
		o.eraseIDs = append(o.eraseIDs, row["id"].(string))
	}
	err = o.tx.QueryRow("delete from personal_memos where id=? and user_id=? returning id", p[1], o.user.Id).Scan(&id)
	return M{"ok": true}, err
}

func memoKind(kind string) bool { return kind == "note" || kind == "checklist" || kind == "vault" }

func (m *memo) matches(q string) bool {
	if q == "" || strings.Contains(fileSearchText(m.Title), q) || strings.Contains(fileSearchText(m.Content), q) {
		return true
	}
	for _, item := range m.Items {
		if strings.Contains(fileSearchText(item.Text), q) {
			return true
		}
	}
	for _, f := range m.Files {
		if strings.Contains(fileSearchText(f.Name), q) {
			return true
		}
	}
	return false
}

func (o *teamOp) memos(id, kind, q string) ([]memo, error) {
	if kind != "" && !memoKind(kind) {
		return nil, invalid
	}
	rows, err := o.tx.Query(`select m.id,m.kind,lt_dec(m.title),lt_dec(m.content),lt_dec(m.items_json),m.is_pinned,m.created_at,m.updated_at,
 (select json_group_array(json_object('id',f.id,'name',lt_dec(f.original_name_nfc),'size',f.size_bytes,
 'preview',json(case when f.preview_path!='' then 'true' else 'false' end)) order by f.created_at,f.id)
 from file_infos f where f.memo_id=m.id and f.delete_at=0)
 from personal_memos m where m.user_id=? and (?='' or m.id=?) and (?='' or m.kind=?)
 order by m.is_pinned desc,m.updated_at desc,m.id desc`, o.user.Id, id, id, kind, kind)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []memo{}
	for rows.Next() {
		var m memo
		var items, files []byte
		if err = rows.Scan(&m.ID, &m.Kind, &m.Title, &m.Content, &items, &m.Pinned, &m.Created, &m.Updated, &files); err != nil {
			return nil, err
		}
		if err = json.Unmarshal(items, &m.Items); err != nil {
			return nil, err
		}
		if err = json.Unmarshal(files, &m.Files); err != nil {
			return nil, err
		}
		if m.matches(q) {
			result = append(result, m)
		}
	}
	return result, rows.Err()
}

func (o *teamOp) saveMemo(id, kind string, b memoFields, add, remove []string) (any, error) {
	if len(add) > 20 || len(remove) > 20 || b.Title != nil && utf8.RuneCountInString(*b.Title) > 200 || b.Content != nil && utf8.RuneCountInString(*b.Content) > 32768 {
		return nil, invalid
	}
	var items *string
	if b.Items != nil {
		if len(*b.Items) > 100 {
			return nil, invalid
		}
		for _, item := range *b.Items {
			if strings.TrimSpace(item.Text) == "" || utf8.RuneCountInString(item.Text) > 300 {
				return nil, invalid
			}
		}
		encoded, err := json.Marshal(*b.Items)
		if err != nil {
			return nil, err
		}
		s := string(encoded)
		items = &s
	}
	uid := o.user.Id
	if id == "" {
		id = uuid.NewString()
		res, err := o.tx.Exec(`insert into personal_memos(id,user_id,kind,title,content,items_json,is_pinned,created_at,updated_at)
 select ?,?,?,lt_enc(coalesce(?,'')),lt_enc(coalesce(?,'')),lt_enc(coalesce(?,'[]')),coalesce(?,0),?,?
 where (select count(*) from personal_memos where user_id=?)<500`, id, uid, kind, b.Title, b.Content, items, b.Pinned, o.now, o.now, uid)
		if err != nil {
			return nil, err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return nil, problem{409, "메모는 최대 500개까지 저장할 수 있습니다."}
		}
	} else {
		if b.Title == nil && b.Content == nil && items == nil && b.Pinned == nil && len(add)+len(remove) == 0 {
			return nil, invalid
		}
		res, err := o.tx.Exec(`update personal_memos set title=coalesce(lt_enc(?),title),content=coalesce(lt_enc(?),content),
 items_json=coalesce(lt_enc(?),items_json),is_pinned=coalesce(?,is_pinned),updated_at=? where id=? and user_id=?`, b.Title, b.Content, items, b.Pinned, o.now, id, uid)
		if err != nil {
			return nil, err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return nil, missing
		}
	}
	for _, fid := range remove {
		var erased string
		err := o.tx.QueryRow("delete from file_infos where id=? and memo_id=? returning id", fid, id).Scan(&erased)
		if err != nil {
			return nil, err
		}
		o.eraseIDs = append(o.eraseIDs, erased)
	}
	for _, fid := range add {
		if !validTeamID(fid) {
			return nil, invalid
		}
		res, err := o.tx.Exec(`update file_infos set memo_id=?,pending_scope='' where id=? and uploader_id=? and pending_scope='memo'
 and channel_id is null and post_id is null and schedule_id is null and wiki_id is null and memo_id is null and runbook_step_id is null and delete_at=0 and is_preserved=0`, id, fid, uid)
		if err != nil {
			return nil, err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return nil, forbidden
		}
	}
	rows, err := o.memos(id, "", "")
	if err != nil {
		return nil, err
	}
	if len(rows) != 1 {
		return nil, missing
	}
	m := rows[0]
	if len(m.Files) > 20 || len(m.Items)+len(m.Files) == 0 && strings.TrimSpace(m.Title) == "" && strings.TrimSpace(m.Content) == "" {
		return nil, invalid
	}
	return m, nil
}

type bookmarkInput struct {
	Type   string `json:"target_type"`
	Target string `json:"target_id"`
	Note   string `json:"note"`
}
type bookmark struct {
	bookmarkInput
	ID          string `json:"id"`
	Created     int64  `json:"created_at"`
	Unavailable bool   `json:"unavailable"`
	Channel     string `json:"channel_id"`
	ChannelName string `json:"channel_name"`
	Root        string `json:"root_id"`
	Author      string `json:"author_name"`
	Snippet     string `json:"snippet"`
	FileName    string `json:"file_name"`
	FileSize    int64  `json:"file_size"`
	Preview     bool   `json:"preview"`
	WikiTitle   string `json:"wiki_title"`
}

// Never persist a copy of the target. Resolve metadata only from rows readable
// in the current snapshot, including the original root's private join epoch.
func (o *teamOp) resolveBookmark(b *bookmark) error {
	var err error
	switch b.Type {
	case "post":
		err = o.tx.QueryRow(`select p.channel_id,`+channelTitle+`,coalesce(p.root_id,''),coalesce(nullif(lt_dec(p.webhook_name),''),u.display_name),
 substr(lt_dec(p.message),1,120) from posts p left join posts root on root.id=p.root_id
 join users u on u.id=p.user_id join channels c on c.id=p.channel_id join channel_members m on m.channel_id=c.id
 where p.id=? and m.user_id=? and p.delete_at=0 and p.post_type='' and (c.type!='P' or coalesce(root.created_seq,p.created_seq)>=m.joined_seq)`, b.Target, o.user.Id).
			Scan(&b.Channel, &b.ChannelName, &b.Root, &b.Author, &b.Snippet)
	case "file":
		var thumb string
		err = o.tx.QueryRow(downloadableFileSQL, o.user.Id, b.Target).Scan(&b.FileName, &thumb, &b.FileSize)
		b.Preview = thumb != ""
	case "wiki":
		err = o.tx.QueryRow("select lt_dec(title) from wiki_pages where id=? and deleted_at=0", b.Target).Scan(&b.WikiTitle)
	default:
		return invalid
	}
	if errors.Is(err, sql.ErrNoRows) {
		b.Unavailable = true
		return nil
	}
	return err
}

func (o *teamOp) bookmarks() ([]bookmark, error) {
	rows, err := o.tx.Query(`select id,target_type,target_id,lt_dec(note),created_at from personal_bookmarks where user_id=? order by created_at desc,id desc`, o.user.Id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []bookmark{}
	for rows.Next() {
		var b bookmark
		if err = rows.Scan(&b.ID, &b.Type, &b.Target, &b.Note, &b.Created); err != nil {
			return nil, err
		}
		result = append(result, b)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	for i := range result {
		if err = o.resolveBookmark(&result[i]); err != nil {
			return nil, err
		}
	}
	return result, nil
}

func (o *teamOp) saveBookmark(v *bookmarkInput) (any, error) {
	if v.Target == "" || utf8.RuneCountInString(v.Note) > 200 {
		return nil, invalid
	}
	b := bookmark{bookmarkInput: *v}
	if err := o.resolveBookmark(&b); err != nil {
		return nil, err
	}
	if b.Unavailable {
		return nil, forbidden
	}
	err := o.tx.QueryRow(`insert into personal_bookmarks(id,user_id,target_type,target_id,note,created_at)
 select ?,?,?,?,lt_enc(?),? where (select count(*) from personal_bookmarks where user_id=?)<200
 or exists(select 1 from personal_bookmarks where user_id=? and target_type=? and target_id=?)
 on conflict(user_id,target_type,target_id) do update set note=excluded.note returning id,created_at`,
		uuid.NewString(), o.user.Id, v.Type, v.Target, v.Note, o.now, o.user.Id, o.user.Id, v.Type, v.Target).Scan(&b.ID, &b.Created)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, problem{409, "북마크는 최대 200개까지 저장할 수 있습니다."}
	}
	return b, err
}
