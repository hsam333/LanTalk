package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"github.com/gorilla/websocket"
	"io"
	"localmessenger/discovery"
	"localmessenger/trust"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

type Client struct {
	popout             string
	prefs              preferences
	jobs               map[string]*progress
	transferWG         sync.WaitGroup
	transferClosing    bool // protected by mu; no new transfers after shutdown begins
	quitPrompt         func(context.Context, int)
	selected           map[string]selectedFile
	captureMu          sync.Mutex
	downloadMu         sync.Mutex
	downloadDirs       map[string]*downloadDirectory
	prepared           map[string]*preparedJob
	tray               systemTray
	mu                 sync.Mutex
	ctx                context.Context
	chunks             map[string]*stagedFile
	localSaves         map[string]*localSave
	originalCancel     context.CancelFunc
	originalGeneration uint64
	updatedFrom        string
	updateRunning      bool
	dir, addr, csrf    string
	pending            *x509.Certificate
	http               *http.Client
	config             *tls.Config
	socket             *websocket.Conn
	fingerprint        string
	watchID            uint64
	connection         string
	sequence           int
	generation         int
	activity           []frame
}

func (c *Client) Discover() []discovery.Server { return discovery.Search() }

type pin struct{ Address, Fingerprint, PEM string }
type result struct {
	Fingerprint string
	Trusted     bool
}

func (c *Client) filename() string {
	return filepath.Join(c.dir, fmt.Sprintf("%x.json", sha256.Sum256([]byte(c.addr))))
}
func (c *Client) stopSocket() {
	c.watchID++
	if c.socket != nil {
		c.socket.Close()
		c.socket = nil
	}
}
func (c *Client) clear() {
	c.tray.clearTarget()
	c.clearChunks()
	if c.http != nil {
		c.http.CloseIdleConnections()
	}
	if c.socket != nil {
		c.socket.Close()
	}
	c.socket = nil
	c.http = nil
	c.pending = nil
	c.csrf = ""
	c.config = nil
}
func (c *Client) Disconnect() { c.mu.Lock(); defer c.mu.Unlock(); c.clear() }
func (c *Client) Probe(raw string) (result, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.probeLocked(raw, false)
}

// Connect explicitly trusts the first certificate only; Probe/Resume and
// popout startup never take this path.
func (c *Client) Connect(raw string) (result, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.probeLocked(raw, c.popout == "")
}

var errPinMismatch = errors.New("저장된 지문과 다릅니다. 운영자 확인 후 기존 신뢰를 해제하고 다시 등록하세요")

func (c *Client) probeLocked(raw string, autoPin bool) (result, error) {
	c.clear()
	u, e := url.Parse(strings.TrimSpace(raw))
	if e != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Path != "" && u.Path != "/") {
		return result{}, errors.New("https://서버주소:포트 형식으로 입력하세요")
	}
	port := u.Port()
	if port == "" {
		port = "443"
	}
	c.addr = net.JoinHostPort(strings.ToLower(u.Hostname()), port)
	leaf, e := trust.Probe(c.addr)
	if e != nil {
		var network *net.OpError
		if !errors.As(e, &network) {
			c.purge()
		}
		return result{}, errors.New("접속 주소, 인증서 이름·유효기간 및 발급기관의 신뢰 여부를 확인하세요")
	}
	fp := trust.Fingerprint(leaf)
	b, e := os.ReadFile(c.filename())
	if os.IsNotExist(e) {
		c.purge()
		if autoPin {
			if e := c.savePinLocked(leaf, fp); e != nil {
				if os.IsExist(e) {
					return result{}, errPinMismatch
				}
				return result{}, e
			}
			c.connect(leaf)
			return result{fp, true}, nil
		}
		c.pending = leaf
		return result{fp, false}, nil
	}
	var p pin
	if e != nil || json.Unmarshal(b, &p) != nil || p.Address != c.addr || p.Fingerprint != fp || p.PEM != string(certPEM(leaf)) {
		c.purge()
		return result{}, errPinMismatch
	}
	c.connect(leaf)
	return result{fp, true}, nil
}
func certPEM(cert *x509.Certificate) []byte {
	return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: cert.Raw})
}
func (c *Client) Forget() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.clear()
	if c.addr == "" {
		return errors.New("주소를 먼저 확인하세요")
	}
	c.purge()
	e := os.Remove(c.filename())
	if os.IsNotExist(e) {
		return nil
	}
	return e
}
func (c *Client) Approve(fp string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.pending == nil || fp != trust.Fingerprint(c.pending) {
		return errors.New("지문 확인이 필요합니다")
	}
	if e := c.savePinLocked(c.pending, fp); e != nil {
		return e
	}
	c.connect(c.pending)
	return nil
}

func (c *Client) savePinLocked(leaf *x509.Certificate, fp string) error {
	if e := os.MkdirAll(c.dir, 0700); e != nil {
		return e
	}
	b, _ := json.Marshal(pin{c.addr, fp, string(certPEM(leaf))})
	f, e := os.OpenFile(c.filename(), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if e != nil {
		return e
	}
	_, e = f.Write(b)
	ce := f.Close()
	if e != nil {
		return e
	}
	if ce != nil {
		return ce
	}
	return nil
}
func (c *Client) connect(cert *x509.Certificate) {
	c.fingerprint = trust.Fingerprint(cert)
	h, _, _ := net.SplitHostPort(c.addr)
	c.config = trust.Pinned(h, cert)
	c.pending = nil
	jar, _ := cookiejar.New(nil)
	c.http = &http.Client{Transport: &http.Transport{TLSClientConfig: c.config}, Jar: jar, Timeout: 10 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return errors.New("주소 변경 차단") }}
}

var errServerCertificate = errors.New("보안 연결이 끊어졌습니다. 서버 지문을 다시 확인하세요")

func requestTimedOut(err error) bool {
	var network net.Error
	return errors.Is(err, context.DeadlineExceeded) || errors.As(err, &network) && network.Timeout()
}

func (c *Client) Request(path string, body string) (string, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.http == nil {
		return "", errors.New("먼저 서버를 확인하세요")
	}
	method := map[string]string{"setup/status": "GET", "setup/admin": "POST", "auth/login": "POST", "auth/me": "GET", "auth/password": "PATCH", "auth/logout": "POST"}[path]
	if method == "" || len(body) > 8192 {
		return "", errors.New("허용되지 않은 작업입니다")
	}
	if path == "auth/logout" {
		c.tray.clearTarget()
		c.clearChunks()
		c.stopSocket()
	}
	if path == "auth/login" {
		c.tray.clearTarget()
		c.stopSocket()
		c.purge()
	}
	base := "https://" + c.addr
	req, e := http.NewRequest(method, base+"/api/v1/"+path, bytes.NewBufferString(body))
	if e != nil {
		return "", e
	}
	req.Header.Set("Origin", base)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-CSRF-Token", c.csrf)
	client := c.http
	c.mu.Unlock()
	resp, e := client.Do(req)
	var out map[string]any
	var decodeErr error
	if e == nil {
		decodeErr = json.NewDecoder(io.LimitReader(resp.Body, 65536)).Decode(&out)
		resp.Body.Close()
	}
	c.mu.Lock()
	if c.http != client {
		// The server may revoke our socket before the password response arrives.
		if path == "auth/password" && e == nil && resp.StatusCode == 200 && decodeErr == nil && out["ok"] == true && c.csrf == "" && c.http != nil && c.http.Transport == client.Transport {
			return `{"ok":true}`, nil
		}
		return "", errors.New("연결이 변경됐습니다")
	}
	if e != nil {
		var invalid *tls.CertificateVerificationError
		certFailure := errors.As(e, &invalid)
		if path == "auth/logout" || certFailure {
			c.purge()
			c.clear()
		}
		if certFailure {
			return "", errServerCertificate
		}
		if requestTimedOut(e) {
			return "", errors.New("서버 응답 시간이 초과되었습니다. 네트워크 연결을 확인한 뒤 다시 시도하세요")
		}
		return "", errors.New("서버에 연결할 수 없습니다. 서버 실행 상태와 네트워크를 확인하세요")
	}
	if resp.StatusCode == 401 || path == "auth/logout" || path == "auth/password" && resp.StatusCode == 200 {
		c.stopSocket()
		c.purge()
	}
	if decodeErr != nil {
		return "", errors.New("잘못된 서버 응답입니다")
	}
	if csrf, ok := out["csrf"].(string); ok {
		c.csrf = csrf
		delete(out, "csrf")
	}
	if path == "auth/login" && resp.StatusCode == 200 {
		var login struct{ Remember bool }
		json.Unmarshal([]byte(body), &login)
		if login.Remember {
			if err := c.save(req.URL); err != nil {
				c.purge()
				return "", errors.New("Windows 세션 보호에 실패했습니다")
			}
		}
	}
	b, e := json.Marshal(out)
	return string(b), e
}

var wsReadTimeout = 75 * time.Second

func configureWatchDeadline(conn *websocket.Conn, timeout time.Duration) {
	refresh := func() error { return conn.SetReadDeadline(time.Now().Add(timeout)) }
	conn.SetPingHandler(func(data string) error {
		if e := refresh(); e != nil {
			return e
		}
		return conn.WriteControl(websocket.PongMessage, []byte(data), time.Now().Add(3*time.Second))
	})
	conn.SetPongHandler(func(string) error { return refresh() })
}
func (c *Client) Watch() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.http == nil || c.csrf == "" {
		return errors.New("로그인이 필요합니다")
	}
	c.stopSocket()
	ticket := c.watchID
	client := c.http
	d := websocket.Dialer{TLSClientConfig: c.config, Jar: c.http.Jar, HandshakeTimeout: 6 * time.Second}
	endpoint := "wss://" + c.addr + "/api/v1/ws?connection_id=" + url.QueryEscape(c.connection) + "&sequence_number=" + strconv.Itoa(c.sequence)
	headers := http.Header{"Origin": {"https://" + c.addr}, "X-CSRF-Token": {c.csrf}}
	c.mu.Unlock()
	conn, response, e := d.Dial(endpoint, headers)
	var hello frame
	timeout := wsReadTimeout
	if e == nil {
		configureWatchDeadline(conn, timeout)
		conn.SetReadDeadline(time.Now().Add(min(5*time.Second, timeout)))
		if conn.ReadJSON(&hello) != nil || hello.Type != "hello" {
			conn.Close()
			e = errors.New("잘못된 응답")
		}
	}
	c.mu.Lock()
	if c.http != client || c.watchID != ticket {
		if conn != nil {
			conn.Close()
		}
		return errors.New("연결이 변경됐습니다")
	}
	if e != nil {
		var invalid *tls.CertificateVerificationError
		if errors.As(e, &invalid) || response != nil && (response.StatusCode == 401 || response.StatusCode == 403) {
			c.purge()
		}
		if c.csrf == "" {
			c.clear()
		}
		return errors.New("실시간 연결 실패. 서버를 다시 확인하세요")
	}

	c.socket = conn
	c.activity = []frame{hello}
	c.connection = hello.Connection
	c.sequence = hello.Seq
	c.generation++
	go func() {
		revoked := false
		for {
			var msg frame
			if conn.SetReadDeadline(time.Now().Add(timeout)) != nil || conn.ReadJSON(&msg) != nil {
				break
			}
			if msg.Type == "session_revoked" {
				revoked = true
				break
			}
			c.mu.Lock()
			if c.socket != conn {
				c.mu.Unlock()
				return
			}
			gap := msg.Seq != c.sequence+1 || msg.Connection != c.connection
			if !gap {
				c.sequence = msg.Seq
				if msg.Type == "profile_change" {
					c.generation++ // DM titles may also have changed.
				}
				if msg.Type == "diagram_change" || msg.Type == "runbook_change" || msg.Type == "meeting_change" || msg.Type == "whiteboard_change" || msg.Type == "memo_change" || msg.Type == "poll_change" || msg.Type == "notice_change" || msg.Type == "task_change" || msg.Type == "reminder_due" || msg.Type == "scheduled_change" || msg.Type == "wiki_change" || msg.Type == "schedule_change" || msg.Type == "profile_change" || msg.Type == "typing" || msg.Type == "status_change" {
					if len(c.activity) < 128 {
						c.activity = append(c.activity, msg)
					}
				} else {
					c.generation++
				}
			}
			c.mu.Unlock()
			if gap {
				conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(4001, "sync"), time.Now().Add(time.Second))
				break
			}
		}
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.socket == conn {
			if revoked {
				c.tray.clearTarget()
				c.purge()
			}
			conn.Close()
			c.socket = nil
			c.generation++
		}
	}()
	return nil
}
func (c *Client) Activity() []frame {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := c.activity
	c.activity = nil
	return out
}
func (c *Client) Online() bool { c.mu.Lock(); defer c.mu.Unlock(); return c.socket != nil }

type frame struct {
	Scope         string            `json:"scope,omitempty"`
	ID            string            `json:"id,omitempty"`
	PostID        string            `json:"post_id,omitempty"`
	ServerVersion string            `json:"server_version"`
	Status        string            `json:"status"`
	Statuses      map[string]string `json:"statuses"`
	Channel       string            `json:"channel_id"`
	User          string            `json:"user_id"`
	Online        map[string]bool   `json:"online"`
	Name          string            `json:"name"`
	Active        bool              `json:"active"`

	Type       string
	Seq        int
	Connection string `json:"connection_id"`
}

func (c *Client) Generation() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.http == nil || c.csrf == "" {
		return -2
	}
	if c.socket == nil {
		return -1
	}
	return c.generation
}

var route = regexp.MustCompile("^(runbook-templates(/[0-9a-f-]{36})?|runbook-runs(/[0-9a-f-]{36}(/(steps/[0-9a-f-]{36}(/signoff)?|share))?)?|meetings(/[0-9a-f-]{36}(/(actions(/[0-9a-f-]{36}(/push-task)?)?|share))?)?|(diagrams|whiteboards|memos|bookmarks)(/[0-9a-f-]{36})?|admin/webhooks(/[0-9a-f-]{36}(/rotate)?)?|polls/[0-9a-f-]{36}(/(vote|close))?|notices(/[0-9a-f-]{36}(/ack)?)?|tasks(/[0-9a-f-]{36})?|reminders(/[0-9a-f-]{36})?|scheduled-posts(/[0-9a-f-]{36}(/send-now)?)?|holidays(/[0-9a-f-]{36})?|wiki/templates(/[0-9a-f-]{36})?|wiki/pages/reorder|wiki/pages(/[0-9a-f-]{36}(/(move|copy|lock|star|restore|share|icon|subtree|revisions(/[0-9]+/restore)?|files(/[0-9a-f-]{36})?))?)?|schedules(/[0-9a-f-]{36}(/(share|copy|files(/[0-9a-f-]{36})?))?)?|files(/[0-9a-f-]{36}|/delete)?|users|users/me/avatar|users/me/status|admin/files(/delete)?|admin/storage|admin/users(/[A-Z2-7]+/(role|status|reset-password|profile))?|search|mentions/read|auth/profile|channels(/dm|/favorites/reorder|/[A-Z2-7]+(/(polls|scheduled-posts|mentions|favorite|pin|mute|join|posts|typing|pins|events|snapshot|read|members(/[A-Z2-7]+)?))?)?|posts/[A-Z2-7]+(/(thread|reactions|pin))?)$")

func (c *Client) Chat(method, path, body string) (string, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	u, err := url.Parse(path)
	limit := 65536
	if u != nil && (u.Path == "diagrams" || strings.HasPrefix(u.Path, "diagrams/") || u.Path == "runbook-templates" || strings.HasPrefix(u.Path, "runbook-templates/") || u.Path == "meetings" || strings.HasPrefix(u.Path, "meetings/")) {
		limit = 4 << 20
	} else if strings.HasPrefix(path, "whiteboards") {
		limit = (1 << 20) + 8192
	} else if strings.HasPrefix(path, "memos/") || path == "memos" {
		limit = 512 << 10
	} else if strings.HasPrefix(path, "wiki/") {
		limit = 262144
	}
	if err != nil || u.String() != path || u.IsAbs() || u.Host != "" || u.RawPath != "" || !route.MatchString(u.Path) || len(body) > limit || len(path) > 2048 {
		return "", errors.New("지원하지 않는 경로입니다")
	}
	switch method {
	case "POST", "GET", "PATCH", "DELETE":
	default:
		return "", errors.New("지원하지 않는 작업입니다")
	}
	if c.http == nil || c.csrf == "" {
		return "", errors.New("로그인이 필요합니다")
	}
	base := "https://" + c.addr
	req, err := http.NewRequest(method, base+"/api/v1/"+path, bytes.NewBufferString(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Origin", base)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-CSRF-Token", c.csrf)
	client := c.http
	c.mu.Unlock()
	transport := *client
	if strings.HasSuffix(u.Path, "/copy") {
		transport.Timeout = 2 * time.Hour
	}
	if strings.HasPrefix(u.Path, "wiki/pages/") && strings.HasSuffix(u.Path, "/subtree") {
		// A permitted subtree may contain up to 200 full documents.
		transport.Timeout = 2 * time.Minute
	}
	resp, err := transport.Do(req)
	var data []byte
	if err == nil {
		responseLimit := int64(32 << 20)
		if u.Path == "memos" {
			// Up to 500 memos, including checklist text and JSON escapes.
			responseLimit = 256 << 20
		}
		if strings.HasPrefix(u.Path, "wiki/pages/") && strings.HasSuffix(u.Path, "/revisions") {
			// 100 snapshots of 200 KB each, with up to six bytes per JSON escape.
			responseLimit = 128 << 20
		}
		if strings.HasPrefix(u.Path, "wiki/pages/") && strings.HasSuffix(u.Path, "/subtree") {
			responseLimit = localSaveLimit
		}
		data, err = io.ReadAll(io.LimitReader(resp.Body, responseLimit))
		resp.Body.Close()
	}
	c.mu.Lock()
	if c.http != client {
		return "", errors.New("연결이 변경됐습니다")
	}
	if err != nil {
		var invalid *tls.CertificateVerificationError
		if errors.As(err, &invalid) {
			c.purge()
			c.clear()
		}
		return "", errors.New("서버에 연결하지 못했습니다")
	}
	if resp.StatusCode == 401 {
		c.purge()
		c.stopSocket()
	}

	if err != nil || !json.Valid(data) {
		return "", errors.New("대화 응답을 확인할 수 없습니다")
	}
	return strconv.Itoa(resp.StatusCode) + ":" + string(data), nil
}
