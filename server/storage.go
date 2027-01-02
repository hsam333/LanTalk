package main

import (
	"crypto"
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
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

//go:embed schema.sql
var schema string

//go:embed migrate_v3.sql
var filesV3 string

const currentSchemaVersion = 20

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
	crypto, err := openStorageCrypto(dir)
	if err != nil {
		return nil, err
	}
	return openEncryptedDatabase(filepath.Join(dir, "messenger.db"), crypto, true)
}

func openEncryptedDatabase(filename string, crypto *storageCrypto, backup bool) (*sql.DB, error) {
	path, err := filepath.Abs(filename)
	if err != nil {
		return nil, err
	}
	u := url.URL{Scheme: "file", Path: "/" + filepath.ToSlash(path)}
	db, err := crypto.openDB(u.String() + "?_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)&_pragma=synchronous(FULL)&_pragma=secure_delete(ON)&_pragma=temp_store(MEMORY)&_txlock=immediate")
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
	if err = db.QueryRow("pragma user_version").Scan(&n); err != nil {
		return nil, err
	}
	if backup && n > 0 && n < currentSchemaVersion {
		if err = backupBeforeMigration(db, filepath.Dir(path), n); err != nil {
			return nil, fmt.Errorf("이관 전 DB 스냅샷 실패: %w", err)
		}
	}
	tx, err := db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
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
		migration, _, _ = strings.Cut(migration, "-- Migration v8")
		if !found {
			return nil, errors.New("위키 템플릿 DB 전환문 누락")
		}
		if _, err = tx.Exec(migration); err != nil {
			return nil, fmt.Errorf("위키 템플릿 DB 전환 실패: %w", err)
		}
		fallthrough
	case 7:
		_, migration, found := strings.Cut(schema, "-- Migration v8")
		migration, _, _ = strings.Cut(migration, "-- Migration v9")
		if !found {
			return nil, errors.New("알림 설정 DB 전환문 누락")
		}
		if _, err = tx.Exec(migration); err != nil {
			return nil, fmt.Errorf("알림 설정 DB 전환 실패: %w", err)
		}
		fallthrough
	case 8:
		_, migration, found := strings.Cut(schema, "-- Migration v9")
		migration, _, _ = strings.Cut(migration, "-- Migration v10")
		if !found {
			return nil, errors.New("위키 편집기 DB 전환문 누락")
		}
		if _, err = tx.Exec(migration); err != nil {
			return nil, fmt.Errorf("위키 편집기 DB 전환 실패: %w", err)
		}
		fallthrough
	case 9:
		_, migration, found := strings.Cut(schema, "-- Migration v10")
		migration, _, _ = strings.Cut(migration, "-- Migration v11")
		if !found {
			return nil, errors.New("공휴일 DB 전환문 누락")
		}
		if _, err = tx.Exec(migration); err != nil {
			return nil, fmt.Errorf("공휴일 DB 전환 실패: %w", err)
		}
		fallthrough
	case 10:
		_, migration, found := strings.Cut(schema, "-- Migration v11")
		migration, _, _ = strings.Cut(migration, "-- Migration v12")
		if !found {
			return nil, errors.New("v11 migration missing")
		}
		if _, err = tx.Exec(migration); err != nil {
			return nil, fmt.Errorf("v11 migration: %w", err)
		}
		fallthrough
	case 11:
		if err = migrateEncryptedColumns(tx); err != nil {
			return nil, err
		}
		_, migration, found := strings.Cut(schema, "-- Migration v12")
		migration, _, _ = strings.Cut(migration, "-- Migration v13")
		if !found {
			return nil, errors.New("v12 migration missing")
		}
		if _, err = tx.Exec(migration); err != nil {
			return nil, err
		}
		// Persist the vacuum requirement so an interrupted migration retries
		// compaction before opening the service again.
		if _, err = tx.Exec("insert into app_meta(key,value) values('storage_vacuum_pending','1')"); err != nil {
			return nil, err
		}
		fallthrough
	case 12:
		_, migration, found := strings.Cut(schema, "-- Migration v13")
		if !found {
			return nil, errors.New("v13 migration missing")
		}
		migration, _, _ = strings.Cut(migration, "-- Migration v14")
		if _, err = tx.Exec(migration); err != nil {
			return nil, fmt.Errorf("v13 migration: %w", err)
		}
		fallthrough
	case 13:
		_, migration, found := strings.Cut(schema, "-- Migration v14")
		if !found {
			return nil, errors.New("v14 migration missing")
		}
		migration, _, _ = strings.Cut(migration, "-- Migration v15")
		if _, err = tx.Exec(migration); err != nil {
			return nil, fmt.Errorf("v14 migration: %w", err)
		}
		fallthrough
	case 14:
		_, migration, found := strings.Cut(schema, "-- Migration v15")
		if !found {
			return nil, errors.New("v15 migration missing")
		}
		migration, _, _ = strings.Cut(migration, "-- Migration v16")
		if _, err = tx.Exec(migration); err != nil {
			return nil, fmt.Errorf("v15 migration: %w", err)
		}
		fallthrough
	case 15:
		_, migration, found := strings.Cut(schema, "-- Migration v16")
		if !found {
			return nil, errors.New("v16 migration missing")
		}
		migration, _, _ = strings.Cut(migration, "-- Migration v17")
		if _, err = tx.Exec(migration); err != nil {
			return nil, fmt.Errorf("v16 migration: %w", err)
		}
		fallthrough
	case 16:
		_, migration, found := strings.Cut(schema, "-- Migration v17")
		if !found {
			return nil, errors.New("v17 migration missing")
		}
		migration, _, _ = strings.Cut(migration, "-- Migration v18")
		if _, err = tx.Exec(migration); err != nil {
			return nil, fmt.Errorf("v17 migration: %w", err)
		}
		fallthrough
	case 17:
		_, migration, found := strings.Cut(schema, "-- Migration v18")
		if !found {
			return nil, errors.New("v18 migration missing")
		}
		migration, _, _ = strings.Cut(migration, "-- Migration v19")
		if _, err = tx.Exec(migration); err != nil {
			return nil, fmt.Errorf("v18 migration: %w", err)
		}
		fallthrough
	case 18:
		_, migration, found := strings.Cut(schema, "-- Migration v19")
		if !found {
			return nil, errors.New("v19 migration missing")
		}
		migration, _, _ = strings.Cut(migration, "-- Migration v20")
		if _, err = tx.Exec(migration); err != nil {
			return nil, fmt.Errorf("v19 migration: %w", err)
		}
		fallthrough
	case 19:
		_, migration, found := strings.Cut(schema, "-- Migration v20")
		if !found {
			return nil, errors.New("v20 migration missing")
		}
		if _, err = tx.Exec(migration); err != nil {
			return nil, fmt.Errorf("v20 migration: %w", err)
		}
	case currentSchemaVersion:
	default:
		return nil, errors.New("지원하지 않는 DB 버전")
	}
	// Encryption was introduced in v12, not every subsequent schema version.
	// Preserve and authenticate the existing marker on all subsequent upgrades.
	if n < 12 {
		if _, err = tx.Exec("insert into app_meta(key,value) values('storage_key_check',lt_enc('lantalk-storage-key-v1'))"); err != nil {
			return nil, err
		}
	} else {
		var check string
		if err = tx.QueryRow("select lt_dec(value) from app_meta where key='storage_key_check' and substr(value,1,7)='LTENC1:'").Scan(&check); err != nil || check != "lantalk-storage-key-v1" {
			return nil, storageKeyError
		}
	}
	if _, err = tx.Exec(`insert into app_meta(key,value)
 select 'root_admin_id', id from users where role='admin' and not exists
 (select 1 from app_meta where key='root_admin_id') order by created_at,id limit 1`); err != nil {
		return nil, err
	}
	if backup {
		if _, err = tx.Exec("delete from sessions where expires_at<=?", time.Now().Unix()); err != nil {
			return nil, err
		}
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	var pending int
	if err = db.QueryRow("select exists(select 1 from app_meta where key='storage_vacuum_pending')").Scan(&pending); err != nil {
		return nil, err
	}
	if pending != 0 {
		if err = checkpointStorage(db); err != nil {
			return nil, err
		}
		if _, err = db.Exec("VACUUM"); err != nil {
			return nil, fmt.Errorf("저장소 암호화 후 DB 정리 실패: %w", err)
		}
		if err = checkpointStorage(db); err != nil {
			return nil, err
		}
		if _, err = db.Exec("delete from app_meta where key='storage_vacuum_pending'"); err != nil {
			return nil, err
		}
		if err = checkpointStorage(db); err != nil {
			return nil, err
		}
	}
	ok = true
	return db, nil
}

// Existing daily backups may otherwise retain plaintext indefinitely,
// particularly today's backup (dailyBackup deliberately never replaces it).
// Migrate each snapshot transactionally without creating another plaintext
// pre-migration copy or deleting historical snapshots. Named pre-migration
// recovery snapshots are intentionally untouched.
func (c *storageCrypto) migrateDailyBackups(dir string) error {
	folder := filepath.Join(dir, "backups")
	entries, err := os.ReadDir(folder)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, entry := range entries {
		if !entry.Type().IsRegular() {
			continue
		}
		if _, err = time.Parse(dailyBackupLayout, entry.Name()); err != nil {
			continue
		}
		path := filepath.Join(folder, entry.Name())
		abs, e := filepath.Abs(path)
		if e != nil {
			return e
		}
		u := url.URL{Scheme: "file", Path: "/" + filepath.ToSlash(abs), RawQuery: "mode=ro"}
		raw, e := sql.Open("sqlite", u.String())
		if e != nil {
			return e
		}
		var version int
		e = raw.QueryRow("pragma user_version").Scan(&version)
		raw.Close()
		if e != nil {
			return fmt.Errorf("일일 백업 암호화 실패 %s: %w", entry.Name(), e)
		}
		if version == currentSchemaVersion {
			// A previously interrupted migration still has a vacuum marker.
			// Read only to avoid changing unaffected snapshot timestamps.
			check, e := sql.Open("sqlite", u.String())
			if e != nil {
				return e
			}
			var pending int
			e = check.QueryRow("select exists(select 1 from app_meta where key='storage_vacuum_pending')").Scan(&pending)
			check.Close()
			if e != nil {
				return e
			}
			if pending == 0 {
				continue
			}
		}
		if version < 1 || version > currentSchemaVersion {
			return fmt.Errorf("지원하지 않는 일일 백업 버전: %d", version)
		}
		db, e := openEncryptedDatabase(path, c, false)
		if e != nil {
			return fmt.Errorf("일일 백업 암호화 실패 %s: %w", entry.Name(), e)
		}
		if e = db.Close(); e != nil {
			return e
		}
	}
	return nil
}

func checkpointStorage(db *sql.DB) error {
	var busy, log, done int
	if err := db.QueryRow("PRAGMA wal_checkpoint(TRUNCATE)").Scan(&busy, &log, &done); err != nil {
		return err
	}
	if busy != 0 {
		return errors.New("저장소 DB 체크포인트 실패")
	}
	return nil
}

func certificate(dir string, allowed ...netip.Prefix) (tls.Certificate, error) {
	base := filepath.Join(dir, "certs")
	prefixes := localPrefixes()
	local := localCertificateIPs(prefixes)
	hasLANIP := slices.ContainsFunc(local, func(ip netip.Addr) bool {
		return !ip.IsLoopback() && !ip.IsLinkLocalUnicast()
	})
	// Legacy public SANs use the existing separate internal certificate path.
	for _, path := range []string{base, filepath.Join(base, "internal")} {
		pair, err := loadOrGeneratePair(path, nil, local)
		if err != nil {
			return pair, err
		}
		if !validInternalLeaf(pair.Leaf, prefixes, local, allowed) {
			continue
		}
		if !hasLANIP || len(pair.Leaf.IPAddresses) == 0 {
			return pair, nil
		}
		for _, ip := range pair.Leaf.IPAddresses {
			if !ip.IsLoopback() && !ip.IsLinkLocalUnicast() {
				return pair, nil
			}
		}
		return reissueInternalCertificate(path, pair, local)
	}
	return tls.Certificate{}, errors.New("내부 인증서의 주소를 확인하세요")
}

func generatedPair(dir string, external []string) (tls.Certificate, error) {
	var local []netip.Addr
	if len(external) == 0 {
		local = localCertificateIPs(localPrefixes())
	}
	return loadOrGeneratePair(dir, external, local)
}

func loadOrGeneratePair(dir string, external []string, local []netip.Addr) (tls.Certificate, error) {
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
		cert, err := certificatePEM(priv, external, local)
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
		if err = os.WriteFile(crt, cert, 0600); err != nil {
			return tls.Certificate{}, err
		}
	}
	return tls.LoadX509KeyPair(crt, key)
}

func certificatePEM(priv crypto.Signer, external []string, local []netip.Addr) ([]byte, error) {
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if err != nil {
		return nil, err
	}
	now := time.Now()
	t := &x509.Certificate{
		SerialNumber: serial, Subject: pkix.Name{CommonName: "LanTalk"},
		NotBefore: now.Add(-5 * time.Minute), NotAfter: now.AddDate(2, 0, 0),
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	if len(external) == 0 {
		host, _ := os.Hostname()
		t.DNSNames = []string{"localhost", host}
		t.IPAddresses = []net.IP{net.IPv4(127, 0, 0, 1), net.IPv6loopback}
		for _, ip := range local {
			t.IPAddresses = append(t.IPAddresses, net.IP(ip.AsSlice()))
		}
	} else {
		for _, name := range external {
			if ip := net.ParseIP(name); ip != nil {
				t.IPAddresses = append(t.IPAddresses, ip)
			} else {
				t.DNSNames = append(t.DNSNames, name)
			}
		}
	}
	der, err := x509.CreateCertificate(rand.Reader, t, t, priv.Public(), priv)
	if err != nil {
		return nil, err
	}
	return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), nil
}

func reissueInternalCertificate(dir string, pair tls.Certificate, local []netip.Addr) (tls.Certificate, error) {
	// Keep the key so the single-file replacement cannot leave a mismatched pair.
	priv, ok := pair.PrivateKey.(crypto.Signer)
	if !ok {
		return tls.Certificate{}, errors.New("내부 인증서 개인 키의 서명 방식을 확인하세요")
	}
	cert, err := certificatePEM(priv, nil, local)
	if err != nil {
		return tls.Certificate{}, err
	}
	staged, err := os.CreateTemp(dir, "server-crt-*")
	if err != nil {
		return tls.Certificate{}, err
	}
	defer os.Remove(staged.Name())
	if _, err = staged.Write(cert); err == nil {
		err = staged.Sync()
	}
	closeErr := staged.Close()
	if err != nil {
		return tls.Certificate{}, err
	}
	if closeErr != nil {
		return tls.Certificate{}, closeErr
	}
	crt := filepath.Join(dir, "server.crt")
	if err = os.Rename(staged.Name(), crt); err != nil {
		return tls.Certificate{}, err
	}
	return tls.LoadX509KeyPair(crt, filepath.Join(dir, "server.key"))
}
