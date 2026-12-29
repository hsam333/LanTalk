package main

import (
	"database/sql"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const dailyBackupLayout = "messenger-20060102.db"

func prepareBackups(dataDir string) (string, error) {
	dir := filepath.Join(dataDir, "backups")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return "", err
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return "", err
	}
	for _, entry := range entries {
		if !entry.IsDir() && strings.HasSuffix(entry.Name(), ".tmp") {
			if err := os.Remove(filepath.Join(dir, entry.Name())); err != nil {
				return "", err
			}
		}
	}
	return dir, nil
}

func saveSnapshot(db *sql.DB, path string, version int) error {
	temp, err := os.CreateTemp(filepath.Dir(path), "snapshot-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(temp.Name())
	if err := temp.Close(); err != nil {
		return err
	}
	if _, err := db.Exec("VACUUM INTO ?", temp.Name()); err != nil {
		return err
	}
	if err := verifySnapshot(temp.Name(), version); err != nil {
		return err
	}
	return os.Rename(temp.Name(), path)
}

func verifySnapshot(path string, version int) error {
	address := url.URL{Scheme: "file", Path: "/" + filepath.ToSlash(path), RawQuery: "mode=ro"}
	snapshot, err := sql.Open("sqlite", address.String())
	if err != nil {
		return err
	}
	defer snapshot.Close()
	var check string
	if err := snapshot.QueryRow("PRAGMA quick_check").Scan(&check); err != nil {
		return err
	}
	if check != "ok" {
		return fmt.Errorf("백업 DB 검사 실패: %s", check)
	}
	var actual int
	if err := snapshot.QueryRow("PRAGMA user_version").Scan(&actual); err != nil {
		return err
	}
	if actual != version {
		return fmt.Errorf("백업 DB 버전 불일치: %d (기대 %d)", actual, version)
	}
	return nil
}

func backupBeforeMigration(db *sql.DB, dataDir string, version int) error {
	dir, err := prepareBackups(dataDir)
	if err != nil {
		return err
	}
	name := fmt.Sprintf("pre-migration-v%d-to-v%d.db", version, currentSchemaVersion)
	return saveSnapshot(db, filepath.Join(dir, name), version)
}

func dailyBackup(db *sql.DB, dataDir string, now time.Time) error {
	dir, err := prepareBackups(dataDir)
	if err != nil {
		return err
	}
	path := filepath.Join(dir, now.Format(dailyBackupLayout))
	if entry, err := os.Lstat(path); err == nil {
		if entry.Mode().IsRegular() {
			return nil
		}
		return fmt.Errorf("백업 대상이 일반 파일이 아닙니다: %s", path)
	} else if !os.IsNotExist(err) {
		return err
	}
	if err := saveSnapshot(db, path, currentSchemaVersion); err != nil {
		return err
	}

	entries, err := os.ReadDir(dir) // Sorted by filename, which is also date order.
	if err != nil {
		return err
	}
	kept := 0
	for i := len(entries) - 1; i >= 0; i-- {
		entry := entries[i]
		if !entry.Type().IsRegular() {
			continue
		}
		if _, err := time.Parse(dailyBackupLayout, entry.Name()); err != nil {
			continue
		}
		kept++
		if kept > 3 {
			if err := os.Remove(filepath.Join(dir, entry.Name())); err != nil {
				return fmt.Errorf("이전 일일 백업 정리 실패: %w", err)
			}
		}
	}
	return nil
}
