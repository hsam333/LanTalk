package main

import (
	"bytes"
	"encoding/binary"
	"errors"
	_ "golang.org/x/image/bmp"
	"golang.org/x/image/draw"
	_ "golang.org/x/image/tiff"
	_ "golang.org/x/image/webp"
	"image"

	"image/jpeg"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// Read the orientation SHORT from IFD0 without following nested offsets.
func orientation(data []byte) int {
	if i := bytes.Index(data, []byte("Exif\x00\x00")); i >= 0 && !bytes.HasPrefix(data, []byte("II")) && !bytes.HasPrefix(data, []byte("MM")) {
		data = data[i+6:]
	}
	if len(data) < 8 {
		return 1
	}
	var order binary.ByteOrder = binary.LittleEndian
	if string(data[:2]) == "MM" {
		order = binary.BigEndian
	} else if string(data[:2]) != "II" {
		return 1
	}
	if order.Uint16(data[2:]) != 42 {
		return 1
	}
	off := int(order.Uint32(data[4:]))
	if off > len(data)-2 {
		return 1
	}
	n := int(order.Uint16(data[off:]))
	off += 2
	for ; n > 0 && off <= len(data)-12; n-- {
		b := data[off:]
		if order.Uint16(b) == 274 && order.Uint16(b[2:]) == 3 && order.Uint32(b[4:]) == 1 {
			return int(order.Uint16(b[8:]))
		}
		off += 12
	}
	return 1
}

func avatarJPEG(src image.Image, side, rot int) ([]byte, error) {
	b := src.Bounds()
	n := min(b.Dx(), b.Dy())
	crop := image.Rect(0, 0, n, n).Add(image.Pt(b.Min.X+(b.Dx()-n)/2, b.Min.Y+(b.Dy()-n)/2))
	tmp := image.NewRGBA(image.Rect(0, 0, side, side))
	draw.Draw(tmp, tmp.Bounds(), image.White, image.Point{}, draw.Src)
	draw.CatmullRom.Scale(tmp, tmp.Bounds(), src, crop, draw.Over, nil)
	dst := image.NewRGBA(tmp.Bounds())
	m := side - 1
	for y := range side {
		for x := range side {
			i, j := x, y
			switch rot {
			case 2:
				i = m - x
			case 3:
				i, j = m-x, m-y
			case 4:
				j = m - y
			case 5:
				i, j = y, x
			case 6:
				i, j = y, m-x
			case 7:
				i, j = m-y, m-x
			case 8:
				i, j = m-y, x
			}
			dst.SetRGBA(x, y, tmp.RGBAAt(i, j))
		}
	}
	var buf bytes.Buffer
	e := jpeg.Encode(&buf, dst, &jpeg.Options{Quality: 85})
	return buf.Bytes(), e
}

// Called under avatarMu while the caller owns the DB transaction. Capture
// both old images before changing either, then restore any touched files if
// a filesystem operation or the caller's SQL commit fails.
func changeAvatarFiles(dir, uid string, photos map[string][]byte) (rollback func(), err error) {
	if err = os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	type original struct {
		path, size string
		data       []byte
		existed    bool
	}
	var originals []original
	for _, size := range []string{"sm", "lg"} {
		path := filepath.Join(dir, uid+"_"+size+".jpg")
		old := original{path: path, size: size}
		st, e := os.Lstat(path)
		if e == nil {
			if !st.Mode().IsRegular() {
				return nil, errors.New("invalid avatar file")
			}
			old.data, e = os.ReadFile(path)
			if e != nil {
				return nil, e
			}
			old.existed = true
		} else if !os.IsNotExist(e) {
			return nil, e
		}
		originals = append(originals, old)
	}
	touched := 0
	undo := func() {
		for _, old := range originals[:touched] {
			if old.existed {
				_ = os.WriteFile(old.path, old.data, 0600)
			} else {
				_ = os.Remove(old.path)
			}
		}
	}
	for _, old := range originals {
		touched++ // A failed write may already have truncated the old file.
		if photos == nil {
			err = os.Remove(old.path)
			if os.IsNotExist(err) {
				err = nil
			}
		} else {
			err = os.WriteFile(old.path, photos[old.size], 0600)
		}
		if err != nil {
			undo()
			return nil, err
		}
	}
	return undo, nil
}

func (a *app) avatar(w http.ResponseWriter, r *http.Request, id, uid, key string) {
	dir := filepath.Join(a.dir, "avatars")
	if id == "me" {
		id = uid
	}
	if r.Method == "GET" {
		size := r.URL.Query().Get("size")
		if (size != "sm" && size != "lg") || strings.ContainsAny(id, "/\\:") {
			reject(w, 400, invalid.text)
			return
		}
		a.avatarMu.Lock()
		defer a.avatarMu.Unlock()
		var v int
		if a.db.QueryRow("select avatar_version from users where id=? and avatar_version>0", id).Scan(&v) != nil {
			reject(w, 404, missing.text)
			return
		}
		if version := r.URL.Query().Get("v"); version != "" {
			if version != strconv.Itoa(v) {
				reject(w, 404, missing.text)
				return
			}
			w.Header().Set("Cache-Control", "private, max-age=31536000, immutable")
		}
		http.ServeFile(w, r, filepath.Join(dir, id+"_"+size+".jpg"))
		return
	}
	if r.URL.Path != "/api/v1/users/me/avatar" || id != uid || (r.Method != "POST" && r.Method != "DELETE") {
		reject(w, 403, forbidden.text)
		return
	}
	photos := map[string][]byte{}
	fail := func() { reject(w, 500, "사진 저장 실패") }
	if r.Method == "POST" {
		decoding <- struct{}{}
		defer func() { <-decoding }()
		data, e := io.ReadAll(http.MaxBytesReader(w, r.Body, 20<<20))
		if e != nil {
			reject(w, 413, "사진은 20MB까지 가능합니다")
			return
		}
		cfg, _, e := image.DecodeConfig(bytes.NewReader(data))
		if e != nil || cfg.Width < 1 || cfg.Height < 1 || cfg.Width > 24000000/cfg.Height {
			reject(w, 400, "사진 형식 또는 해상도를 확인하세요")
			return
		}
		src, _, e := image.Decode(bytes.NewReader(data))
		if e != nil {
			reject(w, 400, invalid.text)
			return
		}
		rot := orientation(data)
		for size, n := range map[string]int{"sm": 96, "lg": 320} {
			photos[size], e = avatarJPEG(src, n, rot)
			if e != nil {
				fail()
				return
			}
		}
	}
	a.avatarMu.Lock()
	defer a.avatarMu.Unlock()
	tx, e := a.db.Begin()
	if e != nil {
		fail()
		return
	}
	defer tx.Rollback()
	if !live(tx, key) {
		reject(w, 401, forbidden.text)
		return
	}
	var v int
	if len(photos) > 0 {
		// Keep the next cache key unique even after removal resets avatar_version.
		if tx.QueryRow("insert into app_meta(key,value) values(?, '1') on conflict(key) do update set value=value+1 returning value", "avatar:"+uid).Scan(&v) != nil {
			fail()
			return
		}
	}
	if _, e = tx.Exec("update users set avatar_version=?,avatar_preset='' where id=?", v, uid); e != nil {
		fail()
		return
	}
	if v == 0 {
		photos = nil
	}
	undo, e := changeAvatarFiles(dir, uid, photos)
	if e != nil {
		fail()
		return
	}
	committed := false
	defer func() {
		if !committed {
			undo()
		}
	}()
	if tx.Commit() != nil {
		fail()
		return
	}
	committed = true
	a.profileChanged(uid)
	reply(w, 200, M{"avatar_version": v, "avatar_preset": ""})
}
func (a *app) profileChanged(id string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	for p := range a.sockets {
		select {
		case p.transient <- M{"type": "profile_change", "user_id": id}:
		default:
		}
	}
}
