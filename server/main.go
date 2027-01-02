package main

import (
	"bufio"

	"errors"
	"flag"
	"fmt"
	"golang.org/x/term"
	"localmessenger/assets"
	"localmessenger/discovery"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const appVersion = "0.44.0.0"

func main() {
	if e := run(); e != nil {
		fmt.Fprintln(os.Stderr, "실행 실패:", e)
		if interactive() {
			line("Enter를 누르면 창을 닫습니다")
		}
		os.Exit(1)
	}
}
func run() error {
	dir := flag.String("data-dir", "data", "로컬 데이터 폴더")
	addr := flag.String("listen", ":8443", "접속 주소")
	advertise := flag.Bool("discovery", true, "LAN 자동 검색 응답")
	hostname, _ := os.Hostname()
	name := flag.String("name", hostname, "서버 표시 이름")
	setup := flag.Bool("setup", false, "콘솔에서 최초 관리자 등록")
	recoverName := flag.String("recover-admin", "", "서버 중지 후 관리자 암호 재설정")
	flag.Parse()
	abs, err := filepath.Abs(*dir)
	if err != nil {
		return err
	}
	*dir = abs
	lock, err := lockData(*dir)
	if err != nil {
		return err
	}
	defer lock.Close()
	db, err := database(*dir)
	if err != nil {
		return fmt.Errorf("DB 열기 실패: %w", err)
	}
	defer db.Close()
	a, err := newApp(db)
	if err != nil {
		return err
	}
	if *setup || *recoverName != "" {
		var i input
		var id string
		if *setup {
			if a.setup == "" {
				return errors.New("이미 설정을 완료했습니다")
			}
			scan := bufio.NewScanner(os.Stdin)
			fmt.Print("관리자 아이디: ")
			if !scan.Scan() {
				return errors.New("입력 취소")
			}
			i.Username = scan.Text()
			fmt.Print("표시 이름: ")
			if !scan.Scan() {
				return errors.New("입력 취소")
			}
			i.DisplayName = scan.Text()
			i.Code = a.setup
		} else if db.QueryRow("select id from users where username=? and role='admin' and is_active=1", *recoverName).Scan(&id) != nil {
			return errors.New("활성 관리자 계정을 찾을 수 없습니다")
		}
		fmt.Print("새 비밀번호(4자 이상): ")
		p, e := term.ReadPassword(int(os.Stdin.Fd()))
		if e != nil {
			return e
		}
		fmt.Print("\n비밀번호 확인: ")
		again, e := term.ReadPassword(int(os.Stdin.Fd()))
		fmt.Println()
		if e != nil || string(again) != string(p) || !goodPass(string(p)) {
			return errors.New("입력한 비밀번호를 확인하세요")
		}
		i.Password = string(p)
		if *setup {
			err = a.first(i)
		} else {
			err = a.change(id, i.Password, nil, false)
		}
		if err == nil {
			fmt.Println("저장했습니다. 일반 모드로 다시 실행하세요.")
		}
		return err
	}
	cfg, err := loadSettings(*dir, hostname)
	if err != nil {
		return fmt.Errorf("config.json 오류: %w", err)
	}
	flags := map[string]bool{}
	flag.Visit(func(f *flag.Flag) { flags[f.Name] = true })
	if !flags["listen"] {
		*addr = fmt.Sprintf(":%d", cfg.Port)
	}
	if !flags["name"] {
		*name = cfg.Name
	}
	if !flags["discovery"] {
		*advertise = cfg.Discovery
	}
	a.limit = cfg.Max
	if err = a.initFiles(*dir); err != nil {
		return fmt.Errorf("첨부 저장소 오류: %w", err)
	}
	backupErr := errors.Join(a.storage.migrateDailyBackups(*dir), dailyBackup(db, *dir, time.Now()))
	ep, err := endpointsFor(*dir, cfg)
	if err != nil {
		return fmt.Errorf("인증서 읽기 실패: %w", err)
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/api/v1/", a.api)
	mux.Handle("/", http.FileServerFS(assets.Files()))
	srv := http.Server{Addr: *addr, ReadHeaderTimeout: 5 * time.Second, IdleTimeout: 60 * time.Second, TLSConfig: ep.tlsConfig(), Handler: ep.guard(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Security-Policy", "default-src 'self'; connect-src 'self' wss:; img-src 'self' blob: data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if r.URL.Path != "/api/v1/ws" {
			duration := 20 * time.Second
			if strings.HasPrefix(r.URL.Path, "/api/v1/files/") || strings.HasSuffix(r.URL.Path, "/files") {
				duration = time.Minute
				w, r.Body = idleIO(w, r.Body, duration)
			}
			ctl := http.NewResponseController(w)
			_ = ctl.SetReadDeadline(time.Now().Add(duration))
			_ = ctl.SetWriteDeadline(time.Now().Add(duration))
		}
		mux.ServeHTTP(w, r)
	}))}

	listener, e := net.Listen("tcp", *addr)
	if e != nil {
		return fmt.Errorf("포트를 열 수 없습니다: %w", e)
	}
	defer listener.Close()
	if err := a.bindCertificates(ep); err != nil {
		return err
	}
	actualAddr := listener.Addr().String()
	udp, e := discovery.Start(*advertise, actualAddr, *name)
	if e != nil {
		fmt.Println("자동 검색이 시작되지 않았습니다. 서버 주소 입력을 사용하세요.", e)
	} else if udp != nil {
		defer udp.Close()
	}
	certDir, err := activeInternalCertDir(*dir, ep.inside)
	if err != nil {
		return err
	}
	info := ep.info(actualAddr)
	color, restoreMode := consoleColor()
	defer restoreMode()
	snapshot := consoleSnapshot{
		Name: *name, DataDir: *dir, Bind: actualAddr, Port: listener.Addr().(*net.TCPAddr).Port,
		External: cfg.External, Discovery: udp != nil, Info: info,
		MaxUpload: cfg.Max, Backup: latestBackup(*dir), SetupPreamble: !interactive(),
	}
	if a.preservedAttachments > 0 {
		snapshot.Warnings = append(snapshot.Warnings, fmt.Sprintf("DB 기록이 없는 첨부 파일(원본·미리보기) %d개를 보존했습니다. 백업 복원 시 data 폴더 전체를 같은 시점으로 복원하세요.", a.preservedAttachments))
	}
	if recovery, _ := filepath.Glob(filepath.Join(*dir, "backups", "pre-migration-v*-to-v*.db")); len(recovery) > 0 {
		snapshot.Warnings = append(snapshot.Warnings, "이관 전 복구용 백업은 이전 형식(평문)으로 보존됩니다. 백업 폴더 접근 권한을 제한하세요.")
	}
	if backupErr != nil {
		snapshot.Warnings = append(snapshot.Warnings, fmt.Sprint("일일 DB 백업을 완료하지 못했습니다: ", backupErr))
	}
	draw := func(status string) {
		clearScreen()
		current := snapshot
		current.Warnings = append([]string(nil), snapshot.Warnings...)
		if warning := ep.certificateWarning(); warning != "" {
			current.Warnings = append(current.Warnings, warning)
		}
		current.Status = status
		current.Setup = a.activeSetupCode()
		current.UpdateArches = a.clientPatchStatus()
		fmt.Print(renderConsole(current, color))
	}
	if !interactive() {
		draw("")
	}
	a.startScheduler()
	return a.serve(&srv, listener, cfg, certDir, info, draw)
}
