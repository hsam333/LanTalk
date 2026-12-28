package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"database/sql"
	_ "embed"
	"encoding/pem"
	"errors"
	"fmt"
	"golang.org/x/sys/windows"
	"math/big"
	_ "modernc.org/sqlite"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

//go:embed schema.sql
var schema string

//go:embed migrate_v3.sql
var filesV3 string

func lockData(dir string) (*os.File, error) {
	dir, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	if err = os.MkdirAll(dir, 0700); err != nil {
		return nil, err
	}
	real, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return nil, err
	}
	root, err := windows.UTF16PtrFromString(filepath.VolumeName(real) + "\\")
	if err != nil {
		return nil, err
	}
	if strings.HasPrefix(real, "\\\\") || windows.GetDriveType(root) == windows.DRIVE_REMOTE {
		return nil, errors.New("로컬 디스크만 사용할 수 있습니다")
	}
	p, err := windows.UTF16PtrFromString(filepath.Join(real, "app.lock"))
	if err != nil {
		return nil, err
	}
	h, err := windows.CreateFile(p, windows.GENERIC_WRITE, 0, nil, windows.OPEN_ALWAYS, windows.FILE_ATTRIBUTE_NORMAL, 0)
	if err != nil {
		return nil, fmt.Errorf("데이터 폴더가 사용 중이거나 쓰기 권한이 없습니다: %w", err)
	}
	return os.NewFile(uintptr(h), "app.lock"), nil
}
func database(dir string) (*sql.DB, error) {
	path, err := filepath.Abs(filepath.Join(dir, "messenger.db"))
	if err != nil {
		return nil, err
	}
	u := url.URL{Scheme: "file", Path: "/" + filepath.ToSlash(path)}
	db, err := sql.Open("sqlite", u.String()+"?_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)&_pragma=synchronous(FULL)&_txlock=immediate")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	ok := false
	defer func() {
		if !ok {
			db.Close()
		}
	}()
	var mode, v string
	var n int
	if err = db.QueryRow("PRAGMA journal_mode=WAL").Scan(&mode); err != nil || mode != "wal" {
		return nil, fmt.Errorf("WAL 적용 실패: %v", err)
	}
	if err = db.QueryRow("select sqlite_version()").Scan(&v); err != nil {
		return nil, err
	}
	var a, b, c int
	if _, err = fmt.Sscanf(v, "%d.%d.%d", &a, &b, &c); err != nil || a*1000000+b*1000+c < 3051003 {
		return nil, fmt.Errorf("SQLite 3.51.3 이상이 필요합니다: %s", v)
	}
	tx, err := db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if err = tx.QueryRow("pragma user_version").Scan(&n); err != nil {
		return nil, err
	}
	switch n {
	case 0:
		if _, err = tx.Exec(schema); err != nil {
			return nil, err
		}
	case 1, 2:
		// Rebuild the child table inside the existing transaction; keep FKs enabled.
		if _, err = tx.Exec(`
ALTER TABLE channel_members ADD COLUMN is_pinned INTEGER NOT NULL DEFAULT 0 CHECK (is_pinned IN (0,1));
ALTER TABLE posts ADD COLUMN post_type TEXT NOT NULL DEFAULT '' CHECK (post_type IN ('','system'));
ALTER TABLE users ADD COLUMN avatar_version INTEGER NOT NULL DEFAULT 0;
DROP INDEX idx_file_infos_post;
ALTER TABLE file_infos RENAME TO legacy_files;` + filesV3 + `
INSERT INTO file_infos(id,uploader_id,channel_id,post_id,original_name_nfc,mime_type,size_bytes,storage_path,preview_path,width,height,created_at)
SELECT id,uploader_id,channel_id,post_id,original_name_nfc,mime_type,size_bytes,storage_path,preview_path,width,height,created_at FROM legacy_files;
DROP TABLE legacy_files;
PRAGMA user_version=3;`); err != nil {
			return nil, fmt.Errorf("첨부 DB 전환 실패: %w", err)
		}
		fallthrough
	case 3:
		if _, err = tx.Exec(`ALTER TABLE file_infos ADD COLUMN delete_at INTEGER NOT NULL DEFAULT 0;
PRAGMA user_version=4;`); err != nil {
			return nil, fmt.Errorf("첨부 삭제 기록 전환 실패: %w", err)
		}
		fallthrough
	case 4:
		_, migration, found := strings.Cut(schema, "-- Migration v5")
		migration, _, _ = strings.Cut(migration, "-- Migration v6")
		if !found {
			return nil, errors.New("일정 DB 전환문 누락")
		}
		if _, err = tx.Exec(migration); err != nil {
			return nil, fmt.Errorf("일정 DB 전환 실패: %w", err)
		}
		fallthrough
	case 5:
		_, migration, found := strings.Cut(schema, "-- Migration v6")
		migration, _, _ = strings.Cut(migration, "-- Migration v7")
		if !found {
			return nil, errors.New("위키 DB 전환문 누락")
		}
		if _, err = tx.Exec(migration); err != nil {
			return nil, fmt.Errorf("위키 DB 전환 실패: %w", err)
		}
		fallthrough
	case 6:
		_, migration, found := strings.Cut(schema, "-- Migration v7")
		if !found {
			return nil, errors.New("위키 템플릿 DB 전환문 누락")
		}
		if _, err = tx.Exec(migration); err != nil {
			return nil, fmt.Errorf("위키 템플릿 DB 전환 실패: %w", err)
		}
	case 7:
	default:
		return nil, errors.New("지원하지 않는 DB 버전")
	}
	if _, err = tx.Exec(`insert into app_meta(key,value)
 select 'root_admin_id', id from users where role='admin' and not exists
 (select 1 from app_meta where key='root_admin_id') order by created_at,id limit 1`); err != nil {
		return nil, err
	}
	if _, err = tx.Exec("delete from sessions where expires_at<=?", time.Now().Unix()); err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	ok = true
	return db, nil
}
func certificate(dir string) (tls.Certificate, error) {
	base := filepath.Join(dir, "certs")
	pair, e := generatedPair(base, nil)
	if e != nil {
		return pair, e
	}
	// Legacy builds included public interface IPs. Preserve their files for rollback.
	if internalLeaf(pair.Leaf) {
		return pair, nil
	}
	pair, e = generatedPair(filepath.Join(base, "internal"), nil)
	if e == nil && !internalLeaf(pair.Leaf) {
		return tls.Certificate{}, errors.New("내부 인증서의 주소를 확인하세요")
	}
	return pair, e
}
func generatedPair(dir string, external []string) (tls.Certificate, error) {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return tls.Certificate{}, err
	}
	crt, key := filepath.Join(dir, "server.crt"), filepath.Join(dir, "server.key")
	_, ce := os.Stat(crt)
	_, ke := os.Stat(key)
	if os.IsNotExist(ce) && os.IsNotExist(ke) {
		priv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
		if err != nil {
			return tls.Certificate{}, err
		}
		serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
		if err != nil {
			return tls.Certificate{}, err
		}
		host, _ := os.Hostname()
		t := &x509.Certificate{SerialNumber: serial, Subject: pkix.Name{CommonName: "LanTalk"}, NotBefore: time.Now().Add(-5 * time.Minute), NotAfter: time.Now().AddDate(2, 0, 0), DNSNames: []string{"localhost", host}, IPAddresses: []net.IP{net.IPv4(127, 0, 0, 1), net.IPv6loopback}, KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
		if len(external) > 0 {
			t.DNSNames = nil
			t.IPAddresses = nil
			for _, name := range external {
				if ip := net.ParseIP(name); ip != nil {
					t.IPAddresses = append(t.IPAddresses, ip)
				} else {
					t.DNSNames = append(t.DNSNames, name)
				}
			}
		} else {
			addrs, err := net.InterfaceAddrs()
			if err != nil {
				return tls.Certificate{}, err
			}
			for _, addr := range addrs {
				if ip, _, e := net.ParseCIDR(addr.String()); e == nil && (ip.IsPrivate() || ip.IsLinkLocalUnicast()) {
					t.IPAddresses = append(t.IPAddresses, ip)
				}
			}
		}
		der, err := x509.CreateCertificate(rand.Reader, t, t, &priv.PublicKey, priv)
		if err != nil {
			return tls.Certificate{}, err
		}
		k, err := x509.MarshalPKCS8PrivateKey(priv)
		if err != nil {
			return tls.Certificate{}, err
		}
		if err = os.WriteFile(key, pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: k}), 0600); err != nil {
			return tls.Certificate{}, err
		}
		if err = os.WriteFile(crt, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0600); err != nil {
			return tls.Certificate{}, err
		}
	}
	return tls.LoadX509KeyPair(crt, key)
}
