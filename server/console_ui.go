package main

import (
	"bytes"
	"crypto/tls"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode"

	"golang.org/x/sys/windows"
)

type consoleSnapshot struct {
	Name, DataDir, Bind, Info, Setup, Backup, Status string
	Port                                             int
	External, Discovery, SetupPreamble               bool
	MaxUpload                                        int64
	Warnings                                         []string
	UpdateArches                                     string
}

func consoleColor() (bool, func()) {
	if !interactive() {
		return false, func() {}
	}
	h := windows.Handle(os.Stdout.Fd())
	var mode uint32
	if windows.GetConsoleMode(h, &mode) != nil || windows.SetConsoleMode(h, mode|0x0004) != nil {
		return false, func() {}
	}
	return true, func() { _ = windows.SetConsoleMode(h, mode) }
}

func consoleText(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, s)
}

func humanBytes(n int64) string {
	for _, u := range []struct {
		size  int64
		label string
	}{{1 << 30, "GiB"}, {1 << 20, "MiB"}, {1 << 10, "KiB"}} {
		if n >= u.size {
			return fmt.Sprintf("%.4g %s", float64(n)/float64(u.size), u.label)
		}
	}
	return fmt.Sprintf("%d B", n)
}

func latestBackup(dir string) string {
	entries, e := os.ReadDir(filepath.Join(dir, "backups"))
	if e != nil {
		return "data/backups · 확인할 수 없음"
	}
	for i := len(entries) - 1; i >= 0; i-- {
		entry := entries[i]
		if _, e := time.Parse(dailyBackupLayout, entry.Name()); e == nil && entry.Type().IsRegular() {
			return "data/backups/" + entry.Name()
		}
	}
	return "data/backups · 없음"
}

func renderConsole(s consoleSnapshot, color bool) string {
	var b strings.Builder
	style := func(code, value string) string {
		value = consoleText(value)
		if !color {
			return value
		}
		return "\x1b[" + code + "m" + value + "\x1b[0m"
	}
	line := func(format string, args ...any) { fmt.Fprintf(&b, format+"\n", args...) }
	heading := func(label string) { line(""); line("%s", style("1;36", label)) }
	// Legacy piped startup consumers read the setup code before the first
	// HTTPS line. Keep that ordering without duplicating the code.
	if s.SetupPreamble && s.Setup != "" {
		line("최초 설정 코드 (10분, 5회): %s", style("1;37", s.Setup))
	}
	line("%s", style("1", "랜톡 (LanTalk) 서버 v"+appVersion))
	line("%s", style("32", "● 실행 중"))
	line("서버 이름: %s", consoleText(s.Name))
	line("데이터 폴더: %s", consoleText(s.DataDir))
	heading("[사용 중인 포트]")
	network := "열림 (내부망 전용)"
	if s.External {
		network = "열림 (외부망 허용)"
	}
	line("TCP  %-5d  HTTPS / WSS (%s)  %s", s.Port, consoleText(s.Bind), network)
	udp := "꺼짐"
	if s.Discovery {
		udp = "열림"
	}
	line("UDP  38443  LAN 자동 검색  %s", udp)
	line("HTTPS 서버 시작 %s", consoleText(s.Bind))
	heading("[동료 접속 주소 · 인증서 지문]")
	for _, l := range strings.Split(strings.ReplaceAll(s.Info, "\r\n", "\n"), "\n") {
		if strings.HasPrefix(l, "https://") || strings.Contains(l, "SHA-256") {
			line("%s", style("1;37", l))
		} else {
			line("%s", consoleText(l))
		}
	}
	if !s.SetupPreamble && s.Setup != "" {
		line("최초 설정 코드 (10분, 5회): %s", style("1;37", s.Setup))
	}
	heading("[서버 정보]")
	line("첨부 한도: 파일당 %s · 메시지당 100개", humanBytes(s.MaxUpload))
	line("DB 스키마: v%d", currentSchemaVersion)
	line("저장소 암호화: 켜짐 (AES-256-GCM)")
	if s.UpdateArches != "" {
		line("클라이언트 자동 패치: 켜짐 (%s)", consoleText(s.UpdateArches))
	} else {
		line("클라이언트 자동 패치: 대기 (실행 폴더에 lantalk-desktop-v%s.exe 없음)", appVersion)
	}
	line("최근 백업: %s", consoleText(s.Backup))
	if len(s.Warnings) > 0 || s.Status != "" {
		line("")
		line("%s", style("1;33", "[주의 / 안내]"))
		for _, w := range s.Warnings {
			if w != "" {
				line("%s", style("33", w))
			}
		}
		if s.Status != "" {
			line("%s", style("33", s.Status))
		}
	}
	line("")
	line("[S] 설정 · 방화벽 · 인증서   [Q] 정상 종료")
	line("[C] 주소·지문 복사   [I] 상태")
	return b.String()
}

// Locate the actual active internal certificate, including the legacy split layout.
func activeInternalCertDir(data string, active tls.Certificate) (string, error) {
	for _, dir := range []string{filepath.Join(data, "certs"), filepath.Join(data, "certs", "internal")} {
		p, e := tls.LoadX509KeyPair(filepath.Join(dir, "server.crt"), filepath.Join(dir, "server.key"))
		if e == nil && len(active.Certificate) > 0 && bytes.Equal(p.Certificate[0], active.Certificate[0]) {
			return dir, nil
		}
	}
	return "", errors.New("활성 내부 인증서 경로를 확인할 수 없습니다")
}

// Only replace the internal certificate file; the existing key and external
// PEMs remain untouched. Refuse aliases to custom PEMs, including hard links.
func rotateConsoleCertificate(data, dir string, configs ...settings) (tls.Certificate, error) {
	crt, key := filepath.Join(dir, "server.crt"), filepath.Join(dir, "server.key")
	p, e := tls.LoadX509KeyPair(crt, key)
	if e != nil {
		return p, e
	}
	own, e := os.Stat(crt)
	if e != nil {
		return p, e
	}
	for _, cfg := range configs {
		for _, name := range []string{cfg.CertPath, cfg.KeyPath} {
			if name == "" {
				continue
			}
			if !filepath.IsAbs(name) {
				name = filepath.Join(data, name)
			}
			if strings.EqualFold(filepath.Clean(name), filepath.Clean(crt)) {
				return p, errors.New("외부 PEM과 내부 인증서 경로가 겹칩니다")
			}
			if st, e := os.Stat(name); e == nil {
				if os.SameFile(own, st) {
					return p, errors.New("외부 PEM과 내부 인증서 파일이 겹칩니다")
				}
			} else if !os.IsNotExist(e) {
				return p, fmt.Errorf("외부 PEM 경로 확인 실패: %w", e)
			}
			if resolved, e := filepath.EvalSymlinks(name); e == nil {
				if internal, e := filepath.EvalSymlinks(crt); e == nil && strings.EqualFold(resolved, internal) {
					return p, errors.New("외부 PEM과 내부 인증서 경로가 겹칩니다")
				}
			}
		}
	}
	return reissueInternalCertificate(dir, p, localCertificateIPs(localPrefixes()))
}
