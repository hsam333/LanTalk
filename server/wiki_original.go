package main

import (
	"bytes"
	"context"
	"image"
	"io"
	"net/http"
	"path/filepath"
	"strconv"
)

// A pending original is available only to the uploader of a wiki-scoped
// staging upload. The page-scoped route cannot read other attachment scopes.
func (a *app) wikiOriginalAllowed(ctx context.Context, page, id, uid, key string) bool {
	var ok bool
	err := a.db.QueryRowContext(ctx, `select exists(
 select 1 from file_infos f join sessions s on s.token_hash=? and s.user_id=?
 join users u on u.id=s.user_id left join wiki_pages w on w.id=f.wiki_id
 where f.id=? and f.delete_at=0 and f.is_preserved=0 and f.channel_id is null and f.post_id is null and f.schedule_id is null
 and s.expires_at>unixepoch() and u.is_active=1 and u.must_change_password=0
 and ((?='' and f.wiki_id is null and f.pending_scope='wiki' and f.uploader_id=u.id)
 or (w.id=? and (w.deleted_at=0 or w.created_by=u.id or u.role='admin'))))`, key, uid, id, page, page).Scan(&ok)
	return err == nil && ok
}
func (a *app) wikiOriginal(w http.ResponseWriter, r *http.Request, page, id, uid, key string) {
	if !ltUUID(id) || page != "" && !ltUUID(page) {
		reject(w, 404, missing.text)
		return
	}
	if !a.wikiOriginalAllowed(r.Context(), page, id, uid, key) {
		reject(w, 403, forbidden.text)
		return
	}
	f, err := a.storage.openStoredFile(filepath.Join(a.dir, "files", id))
	if err != nil {
		reject(w, 404, missing.text)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() {
		reject(w, 404, missing.text)
		return
	}
	if f.Size() > ltImageLimit {
		reject(w, 413, "원본 이미지 크기 한도 초과")
		return
	}
	data, err := io.ReadAll(io.LimitReader(f, ltImageLimit+1))
	if err != nil || int64(len(data)) != f.Size() && len(data) <= ltImageLimit {
		reject(w, 404, missing.text)
		return
	}
	if len(data) > ltImageLimit {
		reject(w, 413, "원본 이미지 크기 한도 초과")
		return
	}
	cfg, kind, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || kind != "png" && kind != "jpeg" || cfg.Width < 1 || cfg.Height < 1 {
		reject(w, 415, "PNG 또는 JPEG 이미지 원본만 표시할 수 있습니다.")
		return
	}
	if cfg.Width > ltMaxDim || cfg.Height > ltMaxDim || int64(cfg.Width)*int64(cfg.Height) > ltMaxPixels {
		reject(w, 413, "원본 이미지 크기 한도 초과")
		return
	}
	// Recheck after disk I/O so revoked sessions or deleted/moved attachments
	// cannot return a result from the previous authorization.
	if !a.wikiOriginalAllowed(r.Context(), page, id, uid, key) {
		reject(w, 403, forbidden.text)
		return
	}
	w.Header().Set("Content-Type", "image/"+kind)
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(200)
	_, _ = w.Write(data)
}
