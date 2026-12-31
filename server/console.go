package main

import (
	"bufio"
	"context"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"golang.org/x/sys/windows"
	"golang.org/x/term"
	"localmessenger/trust"
	"net"
	"net/http"
	"net/netip"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unicode"
	"unsafe"
)

type settings struct {
	InternalCIDRs []string `json:"internal_cidrs"`
	External      bool     `json:"external_access"`
	Hosts         []string `json:"external_hosts"`
	CertPath      string   `json:"tls_cert_path"`
	KeyPath       string   `json:"tls_key_path"`
	Port          int      `json:"port"`
	Name          string   `json:"name"`
	Discovery     bool     `json:"discovery"`
	Max           int64    `json:"max_upload_bytes"`
}

func (s settings) valid() error {
	if s.Port < 1 || s.Port > 65535 || strings.TrimSpace(s.Name) == "" || len(s.Name) > 96 || strings.IndexFunc(s.Name, unicode.IsControl) >= 0 || s.Max < 1 || s.Max > fileLimit {
		return errors.New("포트(1~65535), 서버 이름, 첨부 상한(1~10737418240 바이트)을 확인하세요")
	}
	if _, e := s.validInternal(); e != nil {
		return e
	}
	return s.validExternal()
}
func (s settings) save(dir string) error {
	if e := s.valid(); e != nil {
		return e
	}
	b, e := json.MarshalIndent(s, "", "  ")
	if e != nil {
		return e
	}
	f, e := os.CreateTemp(dir, "lm-config-*")
	if e != nil {
		return e
	}
	defer os.Remove(f.Name())
	_, e = f.Write(b)
	if e == nil {
		e = f.Sync()
	}
	ce := f.Close()
	if e != nil {
		return e
	}
	if ce != nil {
		return ce
	}
	return os.Rename(f.Name(), filepath.Join(dir, "config.json"))
}
func loadSettings(dir, host string) (settings, error) {
	s := settings{Port: 8443, Name: host, Discovery: true, Max: fileLimit, Hosts: []string{}, InternalCIDRs: []string{}}
	b, e := os.ReadFile(filepath.Join(dir, "config.json"))
	if os.IsNotExist(e) {
		return s, s.save(dir)
	}
	if e != nil {
		return s, e
	}
	if e = json.Unmarshal(b, &s); e != nil {
		return s, e
	}
	return s, s.valid()
}
func interactive() bool {
	return term.IsTerminal(int(os.Stdin.Fd())) && term.IsTerminal(int(os.Stdout.Fd()))
}
func line(prompt string) string {
	fmt.Print(prompt)
	value, _ := bufio.NewReader(os.Stdin).ReadString('\n')
	return strings.TrimSpace(value)
}
func groupFingerprint(fp string) string {
	var groups []string
	for len(fp) >= 4 {
		groups = append(groups, fp[:4])
		fp = fp[4:]
	}
	return strings.Join(groups, " ")
}
func access(addr string, cert *x509.Certificate, local []netip.Addr) string {
	host, port, _ := net.SplitHostPort(addr)
	var urls []string
	if host != "" && !net.ParseIP(host).IsUnspecified() {
		urls = append(urls, "https://"+addr)
	} else {
		for _, ip := range local {
			if ip.Is4() && cert.VerifyHostname(ip.String()) == nil {
				urls = append(urls, "https://"+net.JoinHostPort(ip.String(), port))
			}
		}
		if len(urls) == 0 {
			urls = append(urls, "https://127.0.0.1:"+port+" (이 PC 전용)")
		}
	}
	return strings.Join(urls, "\r\n") + " \r\nSHA-256  " + groupFingerprint(trust.Fingerprint(cert))
}
func clearScreen() {
	if !interactive() {
		return
	}
	h := windows.Handle(os.Stdout.Fd())
	var info windows.ConsoleScreenBufferInfo
	if windows.GetConsoleScreenBufferInfo(h, &info) != nil {
		return
	}
	count := uintptr(info.Size.X) * uintptr(info.Size.Y)
	dll := windows.NewLazySystemDLL("kernel32.dll")
	var written uint32
	for name, value := range map[string]uintptr{"FillConsoleOutputCharacterW": 32, "FillConsoleOutputAttribute": uintptr(info.Attributes)} {
		dll.NewProc(name).Call(uintptr(h), value, count, 0, uintptr(unsafe.Pointer(&written)))
	}
	windows.SetConsoleCursorPosition(h, windows.Coord{})
}
func key() string {
	h := windows.Handle(os.Stdin.Fd())
	var mode uint32
	if windows.GetConsoleMode(h, &mode) != nil || windows.SetConsoleMode(h, mode&^(windows.ENABLE_LINE_INPUT|windows.ENABLE_ECHO_INPUT)) != nil {
		return ""
	}
	defer windows.SetConsoleMode(h, mode)
	var buf [1]uint16
	var n uint32
	if windows.ReadConsole(h, &buf[0], 1, &n, nil) != nil || n != 1 {
		return ""
	}
	return strings.ToUpper(string(rune(buf[0])))
}
func (a *app) settingsMenu(cfg *settings, active settings, certDir string, port int, status *string) error {
	clearScreen()
	fmt.Println("\n[1] 서버 설정  [2] 관리자 암호 복구  [3] 데이터 폴더 열기")
	fmt.Println("[4] Windows 방화벽 허용 등록  [5] 내부용 인증서 재발급  [6] 돌아가기")
	choice := key()
	clearScreen()
	switch choice {
	case "1":
		s := *cfg
		fmt.Println("그대로 두려면 Enter를 누르세요. 변경은 재시작 후 적용됩니다.")
		if v := line(fmt.Sprintf("포트 [%d] > ", s.Port)); v != "" {
			s.Port, _ = strconv.Atoi(v)
		}
		if v := line("서버 이름 [" + s.Name + "] > "); v != "" {
			s.Name = v
		}
		if v := strings.ToUpper(line(fmt.Sprintf("LAN 자동 검색 ON/OFF [%s] > ", map[bool]string{true: "ON", false: "OFF"}[s.Discovery]))); v != "" {
			if v != "ON" && v != "OFF" {
				return errors.New("ON 또는 OFF를 입력하세요")
			}
			s.Discovery = v == "ON"
		}
		if v := line(fmt.Sprintf("파일당 최대 바이트 [%d] (10GiB = 10737418240) > ", s.Max)); v != "" {
			s.Max, _ = strconv.ParseInt(v, 10, 64)
		}
		switch v := line("추가 내부망 대역(CIDR, 쉼표 구분, 예: 98.0.0.0/8 · 초기화: -, Enter 유지) [" + strings.Join(s.InternalCIDRs, ",") + "] > "); v {
		case "":
		case "-":
			s.InternalCIDRs = []string{}
		default:
			s.InternalCIDRs = strings.Split(v, ",")
			for i, cidr := range s.InternalCIDRs {
				s.InternalCIDRs[i] = strings.TrimSpace(cidr)
			}
		}
		mode := map[bool]string{true: "ON", false: "OFF"}[s.External]
		switch strings.ToUpper(line("외부망 접속 ON/OFF [" + mode + "] > ")) {
		case "ON":
			s.External = true
		case "OFF":
			s.External = false
		case "":
		default:
			return errors.New("ON 또는 OFF를 입력하세요")
		}
		if s.External {
			fmt.Println("외부망 접속을 허용합니다. 긴 비밀번호 사용을 권장합니다. 인증서와 네트워크 접근 범위를 확인하세요.")
			if v := line("외부 도메인·공인 IP (쉼표 구분) [" + strings.Join(s.Hosts, ",") + "] > "); v != "" {
				s.Hosts = strings.Split(v, ",")
				for j, v := range s.Hosts {
					s.Hosts[j] = strings.TrimSpace(v)
				}
			}
			fmt.Println("인증서와 키를 모두 비우면 외부용 자체 서명 인증서를 사용합니다. 기존 값 삭제는 - 를 입력하세요.")
			path := func(label, old string) string {
				v := line(label + " [" + old + "] > ")
				if v == "-" {
					return ""
				}
				if v == "" {
					return old
				}
				return strings.Trim(v, "\"")
			}
			s.CertPath = path("인증서 체인 PEM", s.CertPath)
			s.KeyPath = path("개인 키 PEM", s.KeyPath)
			if e := s.validExternal(); e != nil {
				return e
			}
			if s.CertPath != "" {
				if _, e := s.customPair(a.dir); e != nil {
					return e
				}
			}
		}
		if e := s.save(a.dir); e != nil {
			return e
		}
		*cfg = s
		*status = "저장 완료. 서버를 다시 실행하면 적용됩니다. 명령줄 옵션이 우선합니다."
	case "2":
		name := line("복구할 관리자 아이디 > ")
		var id string
		if a.db.QueryRow("select id from users where username=? and role='admin' and is_active=1", name).Scan(&id) != nil {
			return errors.New("활성 관리자 계정을 확인하세요")
		}
		fmt.Print("새 암호(4자 이상) > ")
		p, e := term.ReadPassword(int(os.Stdin.Fd()))
		if e != nil {
			return e
		}
		fmt.Print("\n새 암호 확인 > ")
		again, e := term.ReadPassword(int(os.Stdin.Fd()))
		fmt.Println()
		if e != nil || !goodPass(string(p)) || string(p) != string(again) {
			return errors.New("암호 길이 또는 일치 여부를 확인하세요")
		}
		if e = a.change(id, string(p), nil, false); e != nil {
			return e
		}
		*status = "암호를 변경하고 해당 관리자의 기존 세션을 종료했습니다."
	case "3":
		return exec.Command(filepath.Join(os.Getenv("SystemRoot"), "explorer.exe"), a.dir).Start()
	case "4":
		*status = registerFirewall(port)
	case "5":
		fmt.Println("내부 자체 서명 인증서만 재발급합니다. 외부 인증서와 개인 키는 변경하지 않습니다.")
		fmt.Println("재시작 후 모든 내부망 클라이언트에서 새 SHA-256 지문을 다시 승인해야 합니다.")
		fmt.Println("재발급할까요? [Y/N]")
		if key() != "Y" {
			*status = "재발급을 취소했습니다."
			return nil
		}
		pair, e := rotateConsoleCertificate(a.dir, certDir, active, *cfg)
		if e != nil {
			return e
		}
		*status = "내부 인증서 재발급 완료. 재시작 후 적용됩니다. 새 SHA-256: " + groupFingerprint(trust.Fingerprint(pair.Leaf))
	}
	return nil
}
func (a *app) activeSetupCode() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.setup != "" && time.Now().Before(a.deadline) && a.tries < 5 {
		return a.setup
	}
	return ""
}

func (a *app) console(cfg settings, certDir string, port int, info string, stop func(), draw func(string)) {
	active := cfg
	status := ""
	for {
		// Refresh only the main screen when the setup code expires or is used.
		// A single outstanding key reader avoids interfering with menu input.
		shownSetup := a.activeSetupCode()
		draw(status)
		keys := make(chan string, 1)
		go func() { keys <- key() }()
		ticker := time.NewTicker(time.Second)
		var choice string
	waitKey:
		for {
			select {
			case choice = <-keys:
				break waitKey
			case <-ticker.C:
				if current := a.activeSetupCode(); current != shownSetup {
					shownSetup = current
					draw(status)
				}
			}
		}
		ticker.Stop()
		status = ""
		switch choice {
		case "":
			return
		case "Q":
			clearScreen()
			fmt.Println("정말 서버를 종료할까요? [Y] 종료  [N] 취소")
			if key() == "Y" {
				stop()
				return
			}
			status = "종료를 취소했습니다."
		case "S":
			if e := a.settingsMenu(&cfg, active, certDir, port, &status); e != nil {
				status = fmt.Sprint("설정 오류: ", e)
			}
		case "C":
			cmd := exec.Command(filepath.Join(os.Getenv("SystemRoot"), "System32", "clip.exe"))
			payload := []byte{255, 254}
			for _, v := range windows.StringToUTF16(info) {
				if v != 0 {
					payload = append(payload, byte(v), byte(v>>8))
				}
			}
			cmd.Stdin = strings.NewReader(string(payload))
			if cmd.Run() != nil {
				status = "클립보드 복사 실패"
			} else {
				status = "접속 주소와 지문을 복사했습니다."
			}
		case "I":
			var channels, files, size int64
			if e := a.db.QueryRow("select (select count(*) from channels),count(*),coalesce(sum(size_bytes),0) from file_infos where delete_at=0").Scan(&channels, &files, &size); e != nil {
				status = e.Error()
				break
			}
			status = fmt.Sprintf("접속자 %d명 | 채널 %d개 | 첨부 %d개 · %.2f MiB\n", len(a.online()), channels, files, float64(size)/(1<<20))
		default:
			continue
		}

	}
}
func (a *app) serve(srv *http.Server, l net.Listener, cfg settings, certDir, info string, draw func(string)) error {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	watchSmokeStdin(stop)
	done := make(chan error, 1)
	go func() { done <- srv.ServeTLS(l, "", "") }()
	if interactive() {
		h := windows.Handle(os.Stdin.Fd())
		var mode uint32
		if windows.GetConsoleMode(h, &mode) == nil {
			defer windows.SetConsoleMode(h, mode)
		}
		go a.console(cfg, certDir, l.Addr().(*net.TCPAddr).Port, info, stop, draw)
	}
	ticker := time.NewTicker(time.Hour)
	defer ticker.Stop()
	for {
		select {
		case err := <-done:
			_ = a.shutdownServer(srv)
			return err
		case <-ticker.C:
			if err := a.sweep(); err != nil {
				fmt.Println("첨부 정리 지연:", err)
			}
		case <-ctx.Done():
			fmt.Println("서버를 종료합니다.")
			return a.shutdownServer(srv)
		}
	}
}

func (a *app) shutdownServer(srv *http.Server) error {
	// Serialize shutdown with WebSocket admission before waiting for peers.
	a.mu.Lock()
	close(a.shutdown)
	a.mu.Unlock()
	timeout, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := srv.Shutdown(timeout); err != nil {
		srv.Close()
	}
	a.peers.Wait()
	_, err := a.db.Exec("pragma wal_checkpoint(truncate)")
	return err
}
