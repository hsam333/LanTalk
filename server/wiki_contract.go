package main

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
)

const (
	wikiUpgradeMessage = "새 버전 앱에서 저장한 문서입니다. 앱을 업데이트하세요."
	wikiUsedMessage    = "위키 문서 본문에서 사용 중인 파일입니다. 본문에서 먼저 제거한 뒤 삭제하세요."
	wikiMissingMessage = "복원할 버전에 삭제된 이미지가 포함되어 있습니다."
	wikiIconMessage    = "다른 사용자가 문서 아이콘을 변경했습니다."
)

type wikiConflict struct {
	message string
	fields  M
}

func (e wikiConflict) Error() string { return e.message }
func writeWikiConflict(w http.ResponseWriter, err error) bool {
	var e wikiConflict
	if !errors.As(err, &e) {
		return false
	}
	details := M{"error": e.message}
	for k, v := range e.fields {
		details[k] = v
	}
	reply(w, 409, details)
	return true
}
func wikiFormat(raw json.RawMessage, current int, bodyChanged bool) (int, error) {
	if raw == nil {
		if current == 1 && bodyChanged {
			return current, problem{409, wikiUpgradeMessage}
		}
		return current, nil
	}
	switch string(raw) {
	case "0":
		return 0, nil
	case "1":
		return 1, nil
	default:
		return current, invalid
	}
}
func wikiIconKey(raw json.RawMessage) (string, error) {
	var key string
	if len(raw) == 0 || raw[0] != '"' || json.Unmarshal(raw, &key) != nil || key != "" && !wikiIcons[key] {
		return "", invalid
	}
	return key, nil
}

type wikiIconInput struct {
	Icon     json.RawMessage `json:"icon"`
	BaseIcon json.RawMessage `json:"base_icon"`
}

func wikiIconTarget(p wikiPage, icon, base json.RawMessage, create bool) (string, error) {
	if icon == nil {
		if base != nil {
			return "", invalid
		}
		return p.Icon, nil
	}
	target, err := wikiIconKey(icon)
	if err != nil {
		return "", err
	}
	if create {
		if base != nil {
			return "", invalid
		}
		return target, nil
	}
	old, err := wikiIconKey(base)
	if err != nil {
		return "", err
	}
	if old != p.Icon && target != p.Icon {
		return "", wikiConflict{wikiIconMessage, M{"reason": "icon_conflict", "current_icon": p.Icon, "current_version": p.Version}}
	}
	return target, nil
}
func (o *wikiRequest) changeWikiIcon(method, id string, i wikiIconInput) (any, error) {
	if method != "POST" {
		return nil, missing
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
	if i.Icon == nil {
		return nil, invalid
	}
	key, err := wikiIconTarget(p, i.Icon, i.BaseIcon, false)
	if err != nil {
		return nil, err
	}
	if key == p.Icon {
		return o.wikiDetail(p)
	}
	if _, err = o.tx.Exec("update wiki_pages set icon=? where id=?", key, id); err != nil {
		return nil, err
	}
	return o.saved(id)
}
func wikiOnlyIcon(p wikiPage, i wikiInput, format int) bool {
	if i.Icon == nil || format != p.Format || len(i.Files)+len(i.Add)+len(i.Remove) != 0 {
		return false
	}
	if i.Parent != nil && *i.Parent != p.Parent || i.Title != nil && wikiText(*i.Title) != p.Title || i.Content != nil && *i.Content != p.Content {
		return false
	}
	if i.Tags != nil {
		tags, err := wikiTags(*i.Tags)
		if err != nil || !slices.Equal(p.Tags, tags) {
			return false
		}
	}
	return true
}

func wikiBodyFileIDs(doc ltDocument) []string {
	ids := []string{}
	seen := map[string]bool{}
	for _, img := range doc.files {
		if !seen[img.id] {
			ids = append(ids, img.id)
			seen[img.id] = true
		}
	}
	return ids
}
func wikiMissingBodyFiles(tx *sql.Tx, page string, doc ltDocument) ([]string, error) {
	// A file may appear as both a download link and an image. If any
	// placement is an image, require its preview in addition to ownership.
	imageRequired := map[string]bool{}
	for _, ref := range doc.files {
		imageRequired[ref.id] = imageRequired[ref.id] || ref.image
	}
	ids := wikiBodyFileIDs(doc)
	missingIDs := []string{}
	for _, id := range ids {
		var n int
		err := tx.QueryRow("select count(*) from file_infos where id=? and wiki_id=? and delete_at=0 and is_preserved=0 and (not ? or preview_path!='')", id, page, imageRequired[id]).Scan(&n)
		if err != nil {
			return nil, err
		}
		if n == 0 {
			missingIDs = append(missingIDs, id)
		}
	}
	return missingIDs, nil
}
func wikiValidateBodyFiles(tx *sql.Tx, page string, doc ltDocument) error {
	ids, err := wikiMissingBodyFiles(tx, page, doc)
	if err != nil {
		return err
	}
	if len(ids) > 0 {
		return problem{400, "본문 파일의 첨부 또는 이미지 형식을 확인하세요."}
	}
	return nil
}
func wikiStoreLinks(tx *sql.Tx, page string, doc ltDocument) error {
	if _, err := tx.Exec("delete from wiki_page_links where page_id=?", page); err != nil {
		return err
	}
	if len(doc.links) == 0 {
		return nil
	}
	stmt, err := tx.Prepare("insert or ignore into wiki_page_links(page_id,target_title) values(?,lt_link(?))")
	if err != nil {
		return err
	}
	defer stmt.Close()
	for _, title := range doc.links {
		if _, err := stmt.Exec(page, title); err != nil {
			return err
		}
	}
	return nil
}

type wikiUsedFile struct {
	FileID    string `json:"file_id"`
	PageID    string `json:"page_id"`
	PageTitle string `json:"page_title"`
}

// Caller authorizes the entire batch first. Parse only the owning v1 pages;
// include soft-deleted pages and check within the deletion transaction.
func wikiDeleteGuard(tx *sql.Tx, ids []string) error {
	if len(ids) == 0 {
		return nil
	}
	used := []wikiUsedFile{}
	type cachedDoc struct {
		title string
		files []string
	}
	cache := map[string]cachedDoc{}
	for _, id := range ids {
		var page string
		err := tx.QueryRow("select w.id from file_infos f join wiki_pages w on w.id=f.wiki_id where f.id=? and w.content_format=1", id).Scan(&page)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return err
		}
		c, ok := cache[page]
		if !ok {
			var source string
			if err := tx.QueryRow("select lt_dec(title),lt_dec(content) from wiki_pages where id=?", page).Scan(&c.title, &source); err != nil {
				return err
			}
			d, err := parseLT(source, 1)
			if err != nil {
				return err
			}
			c.files = wikiBodyFileIDs(d)
			cache[page] = c
		}
		if slices.Contains(c.files, id) {
			used = append(used, wikiUsedFile{id, page, c.title})
		}
	}
	if len(used) > 0 {
		return wikiConflict{wikiUsedMessage, M{"used_files": used}}
	}
	return nil
}
func wikiFilePlaceholder(prefix, caption string) string {
	if strings.TrimSpace(caption) == "" {
		caption = "없음"
	}
	return ltPlain("[" + prefix + ": " + caption + "]")
}

func (ref ltFileRef) placeholderPrefix(image, attachment string) string {
	if ref.image {
		return image
	}
	return attachment
}
