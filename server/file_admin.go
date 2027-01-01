package main

import (
	"context"
	"golang.org/x/sys/windows"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const fileSource = `case when f.runbook_step_id is not null or f.pending_scope='runbook' then 'runbook' when f.memo_id is not null or f.pending_scope='memo' then 'memo' when f.is_preserved=1 then 'archive' when f.wiki_id is not null then 'wiki' when f.schedule_id is not null then 'schedule' when f.post_id is null then 'pending' else c.type end`
const fileTables = " from file_infos f left join channels c on c.id=f.channel_id "

func (a *app) fileAdmin(w http.ResponseWriter, r *http.Request, action, key string, i input) {
	fail := func() { reject(w, 500, "파일 관리 작업에 실패했습니다") }
	tx, e := a.db.BeginTx(r.Context(), nil)
	if e != nil {
		fail()
		return
	}
	defer tx.Rollback()
	if !live(tx, key) {
		reject(w, 403, forbidden.text)
		return
	}
	o := operation{tx: tx}
	var out any
	changed := map[string]bool{}
	calendars := map[string]bool{}
	wikiChanged := false
	switch action {
	case "GET admin/files":
		out, e = o.rows("select f.id,lt_dec(f.original_name_nfc) name,f.size_bytes size,f.created_at,f.uploader_id,u.display_name uploader,lt_dec(coalesce(c.name,f.archived_origin_name)) channel,coalesce(c.type,f.archived_origin_type) origin," + fileSource + " source" + fileTables + "join users u on u.id=f.uploader_id where f.delete_at=0 and f.memo_id is null and f.runbook_step_id is null and f.pending_scope not in ('memo','runbook') order by f.created_at desc,f.id")
	case "GET admin/storage":
		var total, free, available uint64
		path, err := filepath.Abs(a.dir)
		if err != nil {
			fail()
			return
		}
		p, err := windows.UTF16PtrFromString(path)
		if err != nil || windows.GetDiskFreeSpaceEx(p, &available, &total, &free) != nil {
			fail()
			return
		}
		groups, err := o.rows("select " + fileSource + " source,sum(size_bytes) size" + fileTables + "where f.delete_at=0 group by 1")
		if err != nil {
			fail()
			return
		}
		var size int64
		for _, g := range groups {
			size += g["size"].(int64)
		}
		out = M{"total": total, "free": free, "used": total - min(total, free), "files": size, "groups": groups}
	case "POST admin/files/delete":
		if len(i.Files) == 0 || len(i.Files) > 1000 {
			reject(w, 400, invalid.text)
			return
		}
		type deletionTarget struct{ id, cid, pid, sid, wid string }
		targets := make([]deletionTarget, 0, len(i.Files))
		seen := map[string]bool{}
		for _, id := range i.Files {
			if seen[id] {
				reject(w, 409, "목록을 새로고침하세요")
				return
			}
			seen[id] = true
			var cid, pid, sid, wid string
			err := tx.QueryRow(`select coalesce(f.channel_id,''),coalesce(p.id,''),coalesce(f.schedule_id,''),coalesce(f.wiki_id,'') from file_infos f
 left join posts p on p.id=f.post_id and p.channel_id=f.channel_id and p.delete_at=0 and f.is_preserved=0
 where f.id=? and f.delete_at=0 and f.memo_id is null and f.runbook_step_id is null and f.pending_scope not in ('memo','runbook')`, id).Scan(&cid, &pid, &sid, &wid)
			if err != nil {
				reject(w, 409, "목록을 새로고침하세요")
				return
			}
			targets = append(targets, deletionTarget{id, cid, pid, sid, wid})
		}
		if e = wikiDeleteGuard(tx, i.Files); e != nil {
			if !writeWikiConflict(w, e) {
				fail()
			}
			return
		}
		for _, target := range targets {
			id, cid, pid, sid, wid := target.id, target.cid, target.pid, target.sid, target.wid
			if pid == "" && sid == "" && wid == "" {
				if _, e = tx.Exec("delete from file_infos where id=?", id); e != nil {
					fail()
					return
				}
			} else {
				if _, e = tx.Exec(`update file_infos set delete_at=?,size_bytes=0,preview_path='',storage_path='' where id=? and delete_at=0`, time.Now().UnixMilli(), id); e != nil {
					fail()
					return
				}
				if wid != "" {
					wikiChanged = true
					continue
				}
				if sid != "" {
					calendars[sid] = true
					continue
				}
				if _, e = o.event(cid, "post_edited", pid); e != nil {
					fail()
					return
				}
				changed[cid] = true
			}
		}
		out = M{"deleted": len(i.Files)}
	default:
		reject(w, 404, missing.text)
		return
	}
	if e != nil || tx.Commit() != nil {
		fail()
		return
	}
	if action == "GET admin/storage" {
		// Measure the data folder without holding the single SQLite connection.
		exe, err := os.Executable()
		if err != nil || measureUsage(r.Context(), filepath.Dir(exe), a.dir, out.(M)) != nil {
			fail()
			return
		}
	}
	if action == "POST admin/files/delete" {
		for _, id := range i.Files {
			_ = a.erase(id)
		}
	}
	if wikiChanged {
		a.signalWiki()
	}
	for sid := range calendars {
		a.notifySchedule(sid)
	}
	for cid := range changed {
		a.notifyChannel(cid)
	}
	reply(w, 200, out)
}

// Resolve mount points as well as drive letters.
func volumeID(path string) (string, error) {
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return "", err
	}
	mount := make([]uint16, 32768)
	if err = windows.GetVolumePathName(p, &mount[0], uint32(len(mount))); err != nil {
		return "", err
	}
	var id [64]uint16
	if err = windows.GetVolumeNameForVolumeMountPoint(&mount[0], &id[0], uint32(len(id))); err != nil {
		return "", err
	}
	return windows.UTF16ToString(id[:]), nil
}

func measureUsage(ctx context.Context, install, data string, out M) error {
	dir, err := filepath.Abs(data)
	if err != nil {
		return err
	}
	dataVol, err := volumeID(dir)
	if err != nil {
		return err
	}
	installVol, err := volumeID(install)
	if err != nil {
		return err
	}
	var appBytes, attachments, distribution int64
	names := []string{"README.md", "WebView2-Win10.cmd"}
	entries, e := os.ReadDir(install)
	if e != nil {
		return e
	}
	for _, entry := range entries {
		name := strings.ToLower(entry.Name())
		if strings.HasSuffix(name, ".exe") && (strings.HasPrefix(name, "lantalk-server") || strings.HasPrefix(name, "lantalk-desktop")) {
			names = append(names, entry.Name())
		}
	}
	for _, name := range names {
		info, e := os.Lstat(filepath.Join(install, name))
		if os.IsNotExist(e) {
			continue
		}
		if e != nil {
			return e
		}
		if info.Mode().IsRegular() {
			distribution += info.Size()
		}
	}
	for _, base := range []string{dir, filepath.Join(install, "WebView2")} {
		err = filepath.WalkDir(base, func(path string, d fs.DirEntry, e error) error {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if os.IsNotExist(e) {
				return nil
			}
			if e != nil {
				return e
			}
			if !d.Type().IsRegular() {
				return nil
			}
			info, e := d.Info()
			if os.IsNotExist(e) {
				return nil
			}
			if e != nil {
				return e
			}
			if base != dir {
				distribution += info.Size()
				return nil
			}
			appBytes += info.Size()
			relative, e := filepath.Rel(dir, path)
			if e != nil {
				return e
			}
			folder, _, _ := strings.Cut(relative, string(filepath.Separator))
			if strings.EqualFold(folder, "files") || strings.EqualFold(folder, "thumbs") {
				attachments += info.Size()
			}
			return nil
		})
		if err != nil {
			return err
		}
	}
	storageTotals(out, appBytes, attachments, distribution, strings.EqualFold(dataVol, installVol))
	return nil
}

func storageTotals(out M, data, attachments, install int64, sameVolume bool) {
	local := data
	if sameVolume {
		local += install
	}
	out["app_bytes"] = data
	out["attachments_bytes"] = attachments
	out["install_bytes"] = install
	out["chat_data_bytes"] = data - attachments
	out["lantalk_system_bytes"] = install + data - attachments
	out["same_volume"] = sameVolume
	used := out["used"].(uint64)
	out["system_other_bytes"] = used - min(used, uint64(local))
}
