package main

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/gorilla/websocket"
	"golang.org/x/crypto/argon2"
	"golang.org/x/text/unicode/norm"
	"io"
	"math/big"
	"net"
	"net/http"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

type M = map[string]any
type input struct {
	Pinned, Muted, Favorite                        *bool
	OrderedIDs                                     *[]string
	Level                                          string `json:"level"`
	DeleteFiles                                    *bool  `json:"delete_files"`
	Remember                                       bool
	Role, Status                                   string
	Username, DisplayName, Password, Code, Current string
	Name, Type, Description, Message               string
	UserID                                         string `json:"user_id"`
	Root                                           string `json:"root_id"`
	RequestID                                      string `json:"client_request_id"`
	Seq                                            int64  `json:"seq"`

	Emoji   string
	Files   []string `json:"file_ids"`
	PostIDs []string `json:"post_ids"`
	Channel string   `json:"channel_id"`
	Active  *bool
}
type account struct {
	Id, Username, DisplayName, Role string
	MustChange                      bool
}
type app struct {
	avatarMu  sync.Mutex
	statuses  map[string]string
	cleanup   sync.Map
	limit     int64
	dir       string
	db        *sql.DB
	storage   *storageCrypto
	mu        sync.Mutex
	setup     string
	deadline  time.Time
	tries     int
	sockets   map[*peer]bool
	shutdown  chan struct{}
	peers     sync.WaitGroup
	typed     map[[2]string]time.Time
	lastSweep time.Time
	attempts  map[string]int
	reset     time.Time

	preservedAttachments int // Counted once at startup for the console warning.
	updateMu             sync.Mutex
	updateDirs           []string
	updateCache          map[string]clientPatch
}

func token() string          { return rand.Text() + rand.Text() }
func digest(s string) string { return fmt.Sprintf("%x", sha256.Sum256([]byte(s))) }

var hashing = make(chan struct{}, 4)

func hash(p, s string) string {
	hashing <- struct{}{}
	defer func() { <-hashing }()
	return s + "." + base64.RawStdEncoding.EncodeToString(argon2.IDKey([]byte(p), []byte(s), 2, 19456, 1, 32))
}
func verify(p, h string) bool {
	salt, _, ok := strings.Cut(h, ".")
	return ok && subtle.ConstantTimeCompare([]byte(hash(p, salt)), []byte(h)) == 1
}

var nameRE = regexp.MustCompile("^[a-zA-Z0-9_.-]{1,48}$")

func valid(i input) bool {
	return nameRE.MatchString(i.Username) && strings.TrimSpace(i.DisplayName) != "" && len(i.DisplayName) <= 192 && goodPass(i.Password)
}
func goodPass(s string) bool { return len([]rune(s)) >= 4 && len(s) <= 512 }
func newApp(db *sql.DB) (*app, error) {
	var dbPath string
	if err := db.QueryRow("select file from pragma_database_list where name='main'").Scan(&dbPath); err != nil {
		return nil, err
	}
	storage, err := openStorageCrypto(filepath.Dir(dbPath))
	if err != nil {
		return nil, err
	}
	var check string
	if err = db.QueryRow("select value from app_meta where key='storage_key_check'").Scan(&check); err != nil {
		return nil, err
	}
	if plain, e := storage.decText(check); e != nil || !strings.HasPrefix(check, textEnvelope) || plain != "lantalk-storage-key-v1" {
		return nil, storageKeyError
	}
	a := &app{db: db, storage: storage, sockets: map[*peer]bool{}, shutdown: make(chan struct{}), attempts: map[string]int{}}
	var n int
	if err := db.QueryRow("select exists(select 1 from app_meta where key='setup_completed') or exists(select 1 from users)").Scan(&n); err != nil {
		return nil, err
	}
	if n == 0 {
		code, err := rand.Int(rand.Reader, big.NewInt(100000000))
		if err != nil {
			return nil, err
		}
		a.setup = fmt.Sprintf("%08d", code)
		a.deadline = time.Now().Add(10 * time.Minute)
	}
	return a, nil
}
func addUser(tx *sql.Tx, i input, role, hashed string) error {
	_, err := tx.Exec("insert into users(id,username,display_name,password_hash,role,must_change_password,created_at,updated_at) values(?,?,?,?,?,?,unixepoch(),unixepoch())", rand.Text(), i.Username, i.DisplayName, hashed, role, role == "member")
	return err
}

func (a *app) checkCode(i input) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.setup == "" || time.Now().After(a.deadline) || a.tries >= 5 {
		return errors.New("설정 코드가 만료됐거나 등록이 완료됐습니다")
	}
	if subtle.ConstantTimeCompare([]byte(i.Code), []byte(a.setup)) != 1 {
		a.tries++
		return errors.New("설정 코드를 확인하세요")
	}
	return nil
}
func (a *app) first(i input) error {
	if err := a.checkCode(i); err != nil {
		return err
	}
	if !valid(i) {
		return errors.New("아이디, 표시 이름, 4자 이상 비밀번호가 필요합니다")
	}
	hashed := hash(i.Password, rand.Text())
	tx, err := a.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err = tx.Exec("insert into app_meta(key,value) values('setup_completed','1')"); err != nil {
		return err
	}
	if err = addUser(tx, i, "admin", hashed); err != nil {
		return err
	}
	if _, err = tx.Exec("insert into app_meta(key,value) select 'root_admin_id',id from users where username=?", i.Username); err != nil {
		return err
	}
	if err = tx.Commit(); err == nil {
		a.mu.Lock()
		a.setup = ""
		a.mu.Unlock()
	}
	return err
}
func reply(w http.ResponseWriter, n int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(n)
	json.NewEncoder(w).Encode(v)
}
func reject(w http.ResponseWriter, n int, msg string) { reply(w, n, M{"error": msg}) }
func loopback(r *http.Request) bool {
	ip, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil || !(ip == "127.0.0.1" || ip == "::1") {
		return false
	}
	host := r.Host
	if h, _, e := net.SplitHostPort(host); e == nil {
		host = h
	}
	return host == "localhost" || host == "127.0.0.1" || host == "::1" || host == "[::1]"
}
func (a *app) api(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	path := strings.TrimPrefix(r.URL.Path, "/api/v1/")
	action := r.Method + " " + path
	ws := action == "GET ws"
	mut := r.Method != "GET"
	if (ws || mut) && r.Header.Get("Origin") != "https://"+r.Host {
		reject(w, 403, "요청 출처를 확인하세요")
		return
	}
	// The enclosing endpoint has already applied LAN/external and TLS policy.
	// Only these exact read-only patch routes are accessible before login.
	if action == "GET client-update" || action == "GET client-update/binary" {
		a.clientUpdate(w, r, path == "client-update/binary")
		return
	}
	var i input
	var scheduleBody scheduleInput
	var holidayBody holidayInput
	parts0 := strings.Split(path, "/")
	var wikiBody any
	if parts0[0] == "wiki" {
		wikiBody = wikiPayload(parts0)
	}
	upload := r.Method == "POST" && (path == "wiki/files" || path == "schedules/files" || path == "users/me/avatar" || len(parts0) == 3 && parts0[0] == "channels" && parts0[2] == "files")
	if mut && !upload && (r.Method != "DELETE" || r.ContentLength != 0) {
		if r.Header.Get("Content-Type") != "application/json" {
			reject(w, 415, "JSON 요청이 필요합니다")
			return
		}
		limit := int64(65536)
		var target any = &i
		// Keep field presence for /mute so null cannot count as omission.
		muteBody := struct {
			Level json.RawMessage `json:"level"`
			Muted json.RawMessage `json:"muted"`
		}{}
		mute := r.Method == "PATCH" && len(parts0) == 3 && parts0[0] == "channels" && parts0[2] == "mute"
		favoriteBody := struct {
			Favorite *bool `json:"favorite"`
		}{}
		orderBody := struct {
			OrderedIDs *[]string `json:"ordered_ids"`
		}{}
		favorite := r.Method == "PATCH" && len(parts0) == 3 && parts0[0] == "channels" && parts0[2] == "favorite"
		reorder := action == "POST channels/favorites/reorder"
		if favorite {
			target = &favoriteBody
		} else if reorder {
			target = &orderBody
		} else if parts0[0] == "schedules" {
			target = &scheduleBody
		} else if parts0[0] == "holidays" {
			target = &holidayBody
		} else if parts0[0] == "wiki" {
			target, limit = wikiBody, 262144
		} else if mute {
			target = &muteBody
		}
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
		dec.DisallowUnknownFields()
		if dec.Decode(target) != nil || dec.Decode(new(any)) != io.EOF {
			reject(w, 400, "입력 형식을 확인하세요")
			return
		}
		i.Favorite, i.OrderedIDs = favoriteBody.Favorite, orderBody.OrderedIDs
		if mute {
			var err error
			switch {
			case muteBody.Level != nil && muteBody.Muted == nil:
				err = json.Unmarshal(muteBody.Level, &i.Level)
			case muteBody.Muted != nil && muteBody.Level == nil:
				err = json.Unmarshal(muteBody.Muted, &i.Muted)
			}
			if err != nil {
				reject(w, 400, "입력 형식을 확인하세요")
				return
			}
		}
	}
	ok := func() { reply(w, 200, M{"ok": true}) }
	fail := func() { reject(w, 500, "저장소 처리에 실패했습니다") }
	if strings.HasPrefix(path, "setup/") {
		a.mu.Lock()
		closed := a.setup == ""
		a.mu.Unlock()
		if !loopback(r) || closed {
			reject(w, 404, "설정할 수 없습니다")
			return
		}
		switch action {
		case "GET setup/status":
			ok()
		case "POST setup/admin":
			if err := a.first(i); err != nil {
				reject(w, 400, "설정 코드 또는 입력값을 확인하세요")
				return
			}
			ok()
		default:
			reject(w, 404, "없는 경로입니다")
		}
		return
	}
	if action == "POST auth/login" {
		ip, _, _ := net.SplitHostPort(r.RemoteAddr)
		a.mu.Lock()
		if time.Now().After(a.reset) {
			a.reset = time.Now().Add(time.Minute)
			clear(a.attempts)
		}
		if a.attempts[ip] >= 10 {
			a.mu.Unlock()
			reject(w, 429, "잠시 후 다시 시도하세요")
			return
		}
		a.attempts[ip]++
		window := a.reset
		a.mu.Unlock()
		var id, h string
		err := a.db.QueryRow("select id,password_hash from users where username=? and is_active=1", i.Username).Scan(&id, &h)
		if err != nil || !verify(i.Password, h) {
			reject(w, 401, "아이디 또는 비밀번호를 확인하세요")
			return
		}
		a.mu.Lock()
		if a.reset == window {
			a.attempts[ip]--
		}
		a.mu.Unlock()
		sid, csrf := token(), token()
		ttl, age := 28800, 0
		if i.Remember {
			ttl, age = 2592000, 2592000
		}
		res, err := a.db.Exec("insert into sessions select ?,id,?,?,unixepoch()+?,unixepoch() from users where id=? and is_active=1 and password_hash=?", rand.Text(), digest(sid), csrf, ttl, id, h)
		if err != nil {
			fail()
			return
		}
		if n, _ := res.RowsAffected(); n != 1 {
			fail()
			return
		}
		a.setStatus(id, "online")
		http.SetCookie(w, &http.Cookie{MaxAge: age, Name: "__Host-lm", Value: sid, Path: "/", HttpOnly: true, Secure: true, SameSite: http.SameSiteLaxMode})
		reply(w, 200, M{"csrf": csrf})
		return
	}
	cookie, err := r.Cookie("__Host-lm")
	if err != nil {
		reject(w, 401, "로그인이 필요합니다")
		return
	}
	key := digest(cookie.Value)
	var user account
	var csrf string
	var exp int64
	err = a.db.QueryRow("select u.id,u.username,u.display_name,u.role,u.must_change_password,s.csrf_token,s.expires_at from sessions s join users u on u.id=s.user_id where token_hash=? and expires_at>unixepoch() and is_active=1", key).Scan(&user.Id, &user.Username, &user.DisplayName, &user.Role, &user.MustChange, &csrf, &exp)
	if err != nil {
		reject(w, 401, "로그인이 필요합니다")
		return
	}
	if mut && subtle.ConstantTimeCompare([]byte(r.Header.Get("X-CSRF-Token")), []byte(csrf)) != 1 {
		reject(w, 403, "요청 확인 실패")
		return
	}
	if user.MustChange && action != "GET auth/me" && action != "PATCH auth/password" && action != "POST auth/logout" {
		reject(w, 403, "PASSWORD_CHANGE_REQUIRED")
		return
	}
	if len(parts0) == 3 && parts0[0] == "users" && parts0[2] == "avatar" {
		a.avatar(w, r, parts0[1], user.Id, key)
		return
	}
	if parts0[0] == "wiki" {
		if upload {
			if _, wrapped := r.Body.(*idleStream); !wrapped {
				w, r.Body = idleIO(w, r.Body, time.Minute)
			}
			a.upload(w, r, "", user.Id, key, "wiki")
		} else if r.Method == "GET" && len(parts0) == 4 && parts0[1] == "pages" && parts0[3] == "export" {
			w, r.Body = idleIO(w, r.Body, time.Minute)
			a.wikiExport(w, r, parts0[2], user, key)
		} else if r.Method == "GET" && len(parts0) == 6 && parts0[1] == "pages" && parts0[3] == "files" && parts0[5] == "original" {
			a.wikiOriginal(w, r, parts0[2], parts0[4], user.Id, key)
		} else if r.Method == "GET" && len(parts0) == 4 && parts0[1] == "files" && parts0[3] == "original" {
			a.wikiOriginal(w, r, "", parts0[2], user.Id, key)
		} else {
			a.wiki(w, r, parts0, user, key, wikiBody)
		}
		return
	}
	if parts0[0] == "schedules" {
		if upload {
			q := r.URL.Query()
			scope, cid := q.Get("scope"), q.Get("channel_id")
			if !validScope(scope, cid) {
				reject(w, 400, invalid.text)
				return
			}
			a.upload(w, r, cid, user.Id, key, scope)
		} else {
			a.schedules(w, r, parts0, user, key, scheduleBody)
		}
		return
	}
	if parts0[0] == "holidays" {
		a.holidays(w, r, parts0, user, key, holidayBody)
		return
	}
	if upload {
		a.upload(w, r, parts0[1], user.Id, key, "")
		return
	}
	if r.Method == "DELETE" && len(parts0) == 2 && parts0[0] == "files" {
		a.discard(w, parts0[1], user.Id)
		return
	}
	if r.Method == "GET" && parts0[0] == "files" {
		if len(parts0) == 1 {
			a.listFiles(w, r, user.Id)
			return
		}
		a.download(w, r, parts0, user.Id)
		return
	}
	if ws {
		up := websocket.Upgrader{HandshakeTimeout: 4 * time.Second}
		c, e := up.Upgrade(w, r, nil)
		if e != nil {
			return
		}
		go a.servePeer(c, key, user.Id, exp)
		return
	}
	switch action {

	case "POST files/delete":
		a.deleteOwnFiles(w, r, user.Id, key, i.Files)
	case "PATCH users/me/status":
		switch i.Status {
		case "online", "away", "busy", "offline":
			a.setStatus(user.Id, i.Status)
			ok()
		default:
			reject(w, 400, "상태를 확인하세요")
		}
	case "GET auth/me":
		reply(w, 200, M{"user": user, "csrf": csrf, "fingerprint": w.Header().Get("X-LanTalk-Fingerprint"), "server_version": appVersion})
	case "POST auth/logout":
		if _, err = a.db.Exec("delete from sessions where token_hash=?", key); err != nil {
			fail()
			return
		}
		a.closeSockets(key)
		http.SetCookie(w, &http.Cookie{Name: "__Host-lm", Path: "/", Secure: true, HttpOnly: true, MaxAge: -1})
		ok()
	case "PATCH auth/password":
		var h string
		if !goodPass(i.Password) || i.Password == i.Current || a.db.QueryRow("select password_hash from users where id=?", user.Id).Scan(&h) != nil || !verify(i.Current, h) {
			reject(w, 400, "현재 암호를 확인하고 다른 새 암호를 입력하세요")
			return
		}
		if a.change(user.Id, i.Password, nil, false, key) != nil {
			fail()
			return
		}
		http.SetCookie(w, &http.Cookie{Name: "__Host-lm", Path: "/", Secure: true, HttpOnly: true, MaxAge: -1})
		ok()
	default:
		if !strings.HasPrefix(path, "admin/") {
			a.chat(w, r, path, key, user, i)
			return
		}
		if user.Role != "admin" {
			reject(w, 403, "관리자 전용입니다")
			return
		}
		if path == "admin/files" || path == "admin/files/delete" || path == "admin/storage" {
			a.fileAdmin(w, r, action, key, i)
			return
		}
		parts := strings.Split(path, "/")
		switch {
		case action == "POST admin/users" && valid(i):
			hashed := hash(i.Password, rand.Text())
			tx, e := a.db.Begin()
			if e != nil {
				fail()
				return
			}
			defer tx.Rollback()
			if !live(tx, key) || addUser(tx, i, "member", hashed) != nil || tx.Commit() != nil {
				reject(w, 409, "계정을 만들 수 없습니다")
				return
			}
			a.profileChanged("")
			ok()
		case action == "GET admin/users":
			rows, e := a.db.Query("select id,username,display_name,role,is_active,created_at,avatar_version,exists(select 1 from app_meta where key='root_admin_id' and value=users.id) from users order by username")
			if e != nil {
				fail()
				return
			}
			defer rows.Close()
			list := []M{}
			for rows.Next() {
				var id, name, display, role string
				var active, root bool
				var created, avatar int64
				if rows.Scan(&id, &name, &display, &role, &active, &created, &avatar, &root) != nil {
					fail()
					return
				}
				list = append(list, M{"id": id, "username": name, "display_name": display, "role": role, "is_active": active, "created_at": created, "avatar_version": avatar, "is_root": root})
			}
			if rows.Err() != nil {
				fail()
				return
			}
			reply(w, 200, list)
		case len(parts) == 4 && parts[0] == "admin" && parts[1] == "users":
			if r.Method == "PATCH" && parts[3] == "profile" {
				name := norm.NFC.String(strings.TrimSpace(i.DisplayName))
				if name == "" || len(name) > 192 {
					reject(w, 400, invalid.text)
					return
				}
				res, e := a.db.Exec(`update users set display_name=?,updated_at=unixepoch() where id=? and exists
 (select 1 from sessions s join users u on u.id=s.user_id where s.token_hash=? and s.expires_at>unixepoch() and u.role='admin' and u.is_active=1)`, name, parts[2], key)
				if e != nil {
					fail()
					return
				}
				if n, _ := res.RowsAffected(); n != 1 {
					reject(w, 404, missing.text)
					return
				}
				a.profileChanged(parts[2])
				reply(w, 200, M{"display_name": name})
				return
			}
			var active *bool
			pass, role := "", ""
			if r.Method == "PATCH" && parts[3] == "role" && (i.Role == "admin" || i.Role == "member") {
				role = i.Role
			} else if r.Method == "PATCH" && parts[3] == "status" && i.Active != nil {
				active = i.Active
			} else if r.Method == "POST" && parts[3] == "reset-password" && goodPass(i.Password) {
				pass = i.Password
			} else {
				reject(w, 400, "입력값을 확인하세요")
				return
			}
			// The root ID is immutable once recorded. Console recovery and
			// password changes with the current password use separate paths.
			var root bool
			if a.db.QueryRow("select exists(select 1 from app_meta where key='root_admin_id' and value=?)", parts[2]).Scan(&root) != nil {
				fail()
				return
			}
			if root && (pass == "" || user.Id != parts[2]) {
				reject(w, 403, "최초 관리자 보호 대상입니다")
				return
			}
			if a.updateAccount(parts[2], pass, active, true, role, key) != nil {
				reject(w, 409, "계정 상태 또는 마지막 관리자 보호 규칙을 확인하세요")
				return
			}
			if role != "" || active != nil {
				a.profileChanged(parts[2])
			}
			ok()
		default:
			reject(w, 400, "경로나 입력값을 확인하세요")
		}
	}
}
func live(tx *sql.Tx, key string) bool {
	var n int
	return tx.QueryRow("select 1 from sessions where token_hash=? and expires_at>unixepoch()", key).Scan(&n) == nil
}
func (a *app) change(id, pass string, active *bool, temp bool, keysToCheck ...string) error {
	return a.updateAccount(id, pass, active, temp, "", keysToCheck...)
}
func (a *app) updateAccount(id, pass string, active *bool, temp bool, role string, keysToCheck ...string) error {
	hashed := ""
	if role == "" && active == nil {
		hashed = hash(pass, rand.Text())
	}
	tx, err := a.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if len(keysToCheck) > 0 && !live(tx, keysToCheck[0]) {
		return errors.New("만료된 세션")
	}
	var res sql.Result
	if role != "" {
		res, err = tx.Exec("update users set role=?,updated_at=unixepoch() where id=? and role!=? and (is_active=0 or role!='admin' or (select count(*) from users where role='admin' and is_active=1)>1)", role, id, role)
	} else if active != nil {
		res, err = tx.Exec("update users set is_active=?,updated_at=unixepoch() where id=? and (? or role!='admin' or exists(select 1 from users where role='admin' and is_active=1 and id!=?))", *active, id, *active, id)
	} else {
		res, err = tx.Exec("update users set password_hash=?,must_change_password=?,updated_at=unixepoch() where id=?", hashed, temp, id)
	}
	if err != nil {
		return err
	}
	if n, e := res.RowsAffected(); e != nil || n != 1 {
		return errors.New("계정 변경 불가")
	}
	rows, err := tx.Query("delete from sessions where user_id=? returning token_hash", id)
	if err != nil {
		return err
	}
	var keys []string
	for rows.Next() {
		var k string
		if err = rows.Scan(&k); err != nil {
			rows.Close()
			return err
		}
		keys = append(keys, k)
	}
	if err = rows.Err(); err != nil {
		return err
	}
	if err = tx.Commit(); err != nil {
		return err
	}
	for _, k := range keys {
		a.closeSockets(k)
	}
	return nil
}
