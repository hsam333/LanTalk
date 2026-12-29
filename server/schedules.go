package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
)

// Pointers distinguish omitted PATCH fields from intentional empty values.
type scheduleInput struct {
	Scope     string   `json:"scope"`
	Channel   string   `json:"channel_id"`
	Title     *string  `json:"title"`
	Memo      *string  `json:"memo"`
	Color     *string  `json:"color"`
	Start     *int64   `json:"start_at"`
	End       *int64   `json:"end_at"`
	AllDay    *bool    `json:"all_day"`
	Locked    *bool    `json:"is_locked"`
	Rule      *string  `json:"repeat_rule"`
	Until     *int64   `json:"repeat_until"`
	Remind    *int     `json:"remind_minutes"`
	Files     []string `json:"file_ids"`
	Add       []string `json:"add_file_ids"`
	Remove    []string `json:"remove_file_ids"`
	Share     bool     `json:"share_to_channel"`
	CopyFiles bool     `json:"copy_files"`
}

type schedule struct {
	ID          string         `json:"id"`
	Owner       string         `json:"owner_id"`
	Author      string         `json:"display_name"`
	Scope       string         `json:"scope"`
	Channel     string         `json:"channel_id"`
	Title       string         `json:"title"`
	Memo        string         `json:"memo"`
	Color       string         `json:"color"`
	Start       int64          `json:"start_at"`
	End         int64          `json:"end_at"`
	AllDay      bool           `json:"all_day"`
	IsLocked    bool           `json:"is_locked"`
	Rule        string         `json:"repeat_rule"`
	Until       int64          `json:"repeat_until"`
	Remind      int            `json:"remind_minutes"`
	Files       []scheduleFile `json:"files"`
	SeriesStart int64          `json:"series_start"`
}
type scheduleFile struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Size    int64  `json:"size"`
	Preview bool   `json:"preview"`
	Deleted bool   `json:"deleted"`
	Width   int    `json:"width,omitempty"`
	Height  int    `json:"height,omitempty"`
}

var korea = time.FixedZone("KST", 9*3600)

const dayMS int64 = 86400000
const maxDate int64 = 253402214399999

func validScope(scope, cid string) bool {
	return scope == "personal" && cid == "" || scope == "channel" && cid != ""
}

func (o *operation) destination(scope, cid string) error {
	if !validScope(scope, cid) {
		return invalid
	}
	if scope == "channel" {
		var n int
		if o.tx.QueryRow("select 1 from channel_members m join channels c on c.id=m.channel_id where m.user_id=? and m.channel_id=? and c.type!='D'", o.user.Id, cid).Scan(&n) != nil {
			return forbidden
		}
	}
	return nil
}

func (s *schedule) apply(i scheduleInput) error {
	if i.Locked != nil {
		if s.Scope == "personal" && *i.Locked {
			return invalid
		}
		s.IsLocked = *i.Locked
	}
	if i.Title != nil {
		s.Title = strings.TrimSpace(*i.Title)
	}
	if i.Memo != nil {
		s.Memo = *i.Memo
	}
	if i.Color != nil {
		s.Color = *i.Color
	}
	if i.Start != nil {
		s.Start = *i.Start
	}
	if i.End != nil {
		s.End = *i.End
	}
	if i.AllDay != nil {
		s.AllDay = *i.AllDay
	}
	if i.Rule != nil {
		s.Rule = *i.Rule
	}
	if i.Until != nil {
		s.Until = *i.Until
	}
	if i.Remind != nil {
		s.Remind = *i.Remind
	}
	if s.Title == "" || len([]rune(s.Title)) > 200 || len([]rune(s.Memo)) > 3000 || len(s.Color) > 32 ||
		s.Start < 0 || s.End < s.Start || s.End > maxDate || s.Until < 0 || s.Until > maxDate || (s.Until != 0 && s.Until < s.Start) ||
		!slices.Contains([]string{"", "daily", "weekly", "monthly"}, s.Rule) || !slices.Contains([]int{0, 10, 30, 60}, s.Remind) {
		return invalid
	}
	return nil
}

const selectCalendar = `select s.id,s.owner_id,u.display_name,s.scope,coalesce(s.channel_id,''),s.title,s.memo,s.color,
 s.start_at,s.end_at,s.all_day,s.repeat_rule,s.repeat_until,s.remind_minutes,s.is_locked,
 (select json_group_array(json_object('id',id,'name',case when delete_at=0 then original_name_nfc else '' end,
 'size',size_bytes,'preview',json(case when preview_path!='' and delete_at=0 then 'true' else 'false' end),
 'deleted',json(case when delete_at>0 then 'true' else 'false' end)) order by created_at,id)
 from file_infos where schedule_id=s.id)
 from schedules s join users u on u.id=s.owner_id
 where ((s.scope='personal' and s.owner_id=?1) or
 (s.scope='channel' and s.channel_id in (select m.channel_id from channel_members m join channels c on c.id=m.channel_id where m.user_id=?1 and c.type!='D'))) and `

type calendarScanner interface{ Scan(...any) error }

func scanSchedule(row calendarScanner) (schedule, error) {
	var s schedule
	var files string
	e := row.Scan(&s.ID, &s.Owner, &s.Author, &s.Scope, &s.Channel, &s.Title, &s.Memo, &s.Color, &s.Start, &s.End, &s.AllDay, &s.Rule, &s.Until, &s.Remind, &s.IsLocked, &files)
	if e == nil {
		e = json.Unmarshal([]byte(files), &s.Files)
	}
	s.SeriesStart = s.Start
	return s, e
}
func (o *operation) calendarItem(id string, edit bool) (schedule, error) {
	s, e := scanSchedule(o.tx.QueryRow(selectCalendar+"s.id=?", o.user.Id, id))
	if errors.Is(e, sql.ErrNoRows) || (e == nil && edit && s.Owner != o.user.Id && o.user.Role != "admin" && (s.Scope != "channel" || s.IsLocked)) {
		return s, forbidden
	}
	return s, e
}

// Jump directly to the first possible overlap. Always clamp from the original
// month, so a short February never changes the anchor day in March.
func (s schedule) expand(from, to int64, emit func(schedule) error) error {
	span := s.End - s.Start
	threshold := max(s.Start, from-span)
	start := time.UnixMilli(s.Start).In(korea)
	step := dayMS
	if s.Rule == "weekly" {
		step *= 7
	}
	n := (threshold - s.Start) / step
	if s.Rule == "monthly" {
		first := time.UnixMilli(threshold).In(korea)
		n = int64((first.Year()-start.Year())*12 + int(first.Month()-start.Month()))
	}
	for ; ; n++ {
		switch s.Rule {
		case "daily", "weekly":
			s.Start = s.SeriesStart + n*step
		case "monthly":
			last := time.Date(start.Year(), start.Month()+time.Month(n)+1, 0, start.Hour(), start.Minute(), start.Second(), start.Nanosecond(), korea)
			s.Start = last.AddDate(0, 0, min(0, start.Day()-last.Day())).UnixMilli()
		}
		if s.Start >= to || s.Until > 0 && s.Start > s.Until {
			return nil
		}
		s.End = s.Start + span
		if s.End > from || s.Start >= from {
			if e := emit(s); e != nil {
				return e
			}
		}
		if s.Rule == "" {
			return nil
		}
	}
}

func (o *operation) calendarRange(r *http.Request) ([]schedule, error) {
	q := r.URL.Query()
	from, e1 := strconv.ParseInt(q.Get("from"), 10, 64)
	to, e2 := strconv.ParseInt(q.Get("to"), 10, 64)
	if e1 != nil || e2 != nil || from < 0 || to <= from || to > maxDate || to-from > 366*dayMS {
		return nil, invalid
	}
	rows, e := o.tx.Query(selectCalendar+`s.start_at<? and (s.end_at>=? or (s.repeat_rule!='' and (s.repeat_until=0 or s.repeat_until+s.end_at-s.start_at>=?)))`, o.user.Id, to, from, from)
	if e != nil {
		return nil, e
	}
	defer rows.Close()
	out := []schedule{}
	budget := 28 << 20
	for rows.Next() {
		s, e := scanSchedule(rows)
		if e != nil {
			return nil, e
		}
		raw, _ := json.Marshal(s)
		if e = s.expand(from, to, func(item schedule) error {
			budget -= len(raw) + 64
			if budget < 0 {
				return problem{413, "조회 기간을 줄여 주세요"}
			}
			out = append(out, item)
			return nil
		}); e != nil {
			return nil, e
		}
	}
	slices.SortFunc(out, func(a, b schedule) int {
		if a.Start != b.Start {
			return int(a.Start - b.Start)
		}
		return strings.Compare(a.ID, b.ID)
	})
	return out, rows.Err()
}

func (o *operation) saveCalendar(s schedule, create bool, i scheduleInput, copies map[string]string) error {
	now := time.Now().UnixMilli()
	var e error
	if create {
		_, e = o.tx.Exec(`insert into schedules(id,scope,owner_id,channel_id,title,memo,color,start_at,end_at,all_day,repeat_rule,repeat_until,remind_minutes,is_locked,created_at,updated_at)
   values(?,?,?,nullif(?,''),?,?,?,?,?,?,?,?,?,?,?,?)`, s.ID, s.Scope, s.Owner, s.Channel, s.Title, s.Memo, s.Color, s.Start, s.End, s.AllDay, s.Rule, s.Until, s.Remind, s.IsLocked, now, now)
	} else {
		_, e = o.tx.Exec(`update schedules set title=?,memo=?,color=?,start_at=?,end_at=?,all_day=?,repeat_rule=?,repeat_until=?,remind_minutes=?,is_locked=?,updated_at=? where id=?`, s.Title, s.Memo, s.Color, s.Start, s.End, s.AllDay, s.Rule, s.Until, s.Remind, s.IsLocked, now, s.ID)
	}
	if e != nil {
		return e
	}
	for _, fid := range i.Remove {
		if fid == "" {
			return invalid
		}
		if e = o.removeCalendarFiles(s.ID, fid); e != nil {
			return e
		}
	}
	for _, fid := range append(i.Files, i.Add...) {
		res, e := o.tx.Exec(`update file_infos set schedule_id=?,pending_scope='' where id=? and uploader_id=? and channel_id is nullif(?,'')
  and schedule_id is null and wiki_id is null and post_id is null and is_preserved=0 and delete_at=0 and pending_scope in ('',?)`, s.ID, fid, o.user.Id, s.Channel, s.Scope)
		if e != nil {
			return e
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return forbidden
		}
	}
	for old, id := range copies {
		_, e = o.tx.Exec(`insert into file_infos(id,uploader_id,channel_id,schedule_id,original_name_nfc,mime_type,size_bytes,storage_path,preview_path,width,height,created_at)
  select ?,?,nullif(?,''),?,original_name_nfc,mime_type,size_bytes,?,case when preview_path='' then '' else ? end,width,height,? from file_infos where id=? and delete_at=0`, id, o.user.Id, s.Channel, s.ID, id, id+".jpg", now, old)
		if e != nil {
			return e
		}
	}
	return nil
}
func (o *operation) removeCalendarFiles(sid, fid string) error {
	rows, e := o.rows("delete from file_infos where schedule_id=? and (?='' or id=?) returning id", sid, fid, fid)
	if e != nil {
		return e
	}
	if fid != "" && len(rows) == 0 {
		return missing
	}
	for _, row := range rows {
		o.eraseIDs = append(o.eraseIDs, row["id"].(string))
	}
	return nil
}

func (o *operation) shareSchedule(s schedule) error {
	if s.Channel == "" {
		return invalid
	}
	count := 0
	for _, f := range s.Files {
		if !f.Deleted {
			count++
		}
	}
	format := func(ms int64) string { return time.UnixMilli(ms).In(korea).Format("2006-01-02 15:04") }
	rule := map[string]string{"": "없음", "daily": "매일", "weekly": "매주", "monthly": "매월"}[s.Rule]
	if s.Rule != "" && s.Until != 0 {
		rule += " (" + format(s.Until) + "까지)"
	}
	title := s.Title
	if s.AllDay {
		title += " · 종일"
	}
	o.input = input{RequestID: uuid.NewString(), Message: strings.TrimSpace(fmt.Sprintf("📅 %s\n%s ~ %s\n반복 %s · 첨부 %d개\n%s", title, format(s.Start), format(s.End), rule, count, s.Memo))}
	_, e := (conversation{operation: o, id: s.Channel}).send()
	return e
}

// File copies can take minutes. Release the single SQLite connection during I/O,
// then revalidate the session, both memberships and the entire source file list.
var calendarCopySlots = make(chan struct{}, 2)

func copyCalendarPath(ctx context.Context, src, dst string) error {
	in, e := os.Open(src)
	if e != nil {
		return e
	}
	defer in.Close()
	out, e := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if e != nil {
		return e
	}
	defer out.Close()
	for {
		if e = ctx.Err(); e != nil {
			return e
		}
		_, e = io.CopyN(out, in, 4<<20)
		if errors.Is(e, io.EOF) {
			return out.Close()
		}
		if e != nil {
			return e
		}
	}
}

func (a *app) stageCalendarCopy(ctx context.Context, o *operation, id string, i scheduleInput, copies map[string]string) ([]scheduleFile, error) {
	select {
	case calendarCopySlots <- struct{}{}:
		defer func() { <-calendarCopySlots }()
	default:
		return nil, problem{429, "잠시 후 다시 복사하세요"}
	}
	s, e := o.calendarItem(id, false)
	if e != nil {
		return nil, e
	}
	if e = o.destination(i.Scope, i.Channel); e != nil {
		return nil, e
	}
	if e = o.tx.Rollback(); e != nil {
		return nil, e
	}
	for _, f := range s.Files {
		if f.Deleted {
			continue
		}
		if uuid.Validate(f.ID) != nil {
			return nil, invalid
		}
		next := uuid.NewString()
		copies[f.ID] = next
		path := func(folder, id string) string { return filepath.Join(a.dir, folder, id) }
		if e = copyCalendarPath(ctx, path("files", f.ID), path("files", next)); e != nil {
			return nil, e
		}
		if f.Preview {
			if e = copyCalendarPath(ctx, path("thumbs", f.ID+".jpg"), path("thumbs", next+".jpg")); e != nil {
				return nil, e
			}
		}
	}
	return s.Files, nil
}

func (a *app) schedules(w http.ResponseWriter, r *http.Request, parts []string, user account, key string, i scheduleInput) {
	copies := map[string]string{}
	o := operation{user: user, key: key}
	var changed schedule
	var result any
	run := func() error {
		tx, e := a.db.BeginTx(r.Context(), nil)
		if e != nil {
			return e
		}
		defer tx.Rollback()
		o.tx = tx
		if !live(tx, key) {
			return forbidden
		}
		if len(parts) == 1 && r.Method == "GET" {
			result, e = o.calendarRange(r)
			return e
		}
		create := len(parts) == 1 && r.Method == "POST"
		copyItem := len(parts) == 3 && parts[2] == "copy" && r.Method == "POST"
		share := len(parts) == 3 && parts[2] == "share" && r.Method == "POST"
		edit := len(parts) == 2 && r.Method == "PATCH"
		remove := len(parts) == 2 && r.Method == "DELETE"
		detach := (len(parts) == 3 || len(parts) == 4 && parts[3] != "") && parts[2] == "files" && r.Method == "DELETE"
		if !(create || copyItem || share || edit || remove || detach) {
			return missing
		}
		var original []scheduleFile
		if copyItem && i.CopyFiles {
			_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(2 * time.Hour))
			original, e = a.stageCalendarCopy(r.Context(), &o, parts[1], i, copies)
			if e != nil {
				return e
			}
			tx, e = a.db.BeginTx(r.Context(), nil)
			if e != nil {
				return e
			}
			defer tx.Rollback()
			o.tx = tx
			if !live(tx, key) {
				return forbidden
			}
		}
		var s schedule
		if !create {
			s, e = o.calendarItem(parts[1], !copyItem)
			if e != nil {
				return e
			}
		}
		if edit && (i.Share || i.Locked != nil && *i.Locked != s.IsLocked) && s.Owner != user.Id && user.Role != "admin" {
			return forbidden
		}
		if share {
			if s.Owner != user.Id && user.Role != "admin" {
				return forbidden
			}
			if e = o.shareSchedule(s); e != nil {
				return e
			}
			result = M{"ok": true}
			return tx.Commit()
		}
		if remove || detach {
			fid := ""
			if len(parts) == 4 {
				fid = parts[3]
			}
			if e = o.removeCalendarFiles(s.ID, fid); e != nil {
				return e
			}
			if remove {
				if _, e = tx.Exec("delete from schedules where id=?", s.ID); e != nil {
					return e
				}
			}
			result = M{"ok": true}
		} else {
			if create || copyItem {
				if e = o.destination(i.Scope, i.Channel); e != nil {
					return e
				}
				s.ID, s.Owner, s.Scope, s.Channel = uuid.NewString(), user.Id, i.Scope, i.Channel
			} else if i.Scope != "" && i.Scope != s.Scope || i.Channel != "" && i.Channel != s.Channel {
				return invalid
			}
			if create && (i.Start == nil || i.End == nil) {
				return invalid
			}
			if copyItem {
				if s.Scope == "personal" && i.Locked != nil && *i.Locked {
					return invalid
				}
				if i.CopyFiles && !slices.Equal(original, s.Files) {
					return problem{409, "원본 첨부가 변경되었습니다"}
				}
				if i.Start != nil && i.End == nil {
					end := *i.Start + (s.End - s.Start)
					i.End = &end
				}
				s.IsLocked = false
				i = scheduleInput{Start: i.Start, End: i.End}
			}
			if len(i.Add)+len(i.Files) > 100 || len(i.Remove) > 100 {
				return invalid
			}
			if e = s.apply(i); e != nil {
				return e
			}
			if e = o.saveCalendar(s, create || copyItem, i, copies); e != nil {
				return e
			}
			s, e = o.calendarItem(s.ID, false)
			if e != nil {
				return e
			}
			count := 0
			for _, f := range s.Files {
				if !f.Deleted {
					count++
				}
			}
			if count > 100 {
				return problem{400, "첨부는 100개까지 가능합니다"}
			}
			if i.Share {
				if e = o.shareSchedule(s); e != nil {
					return e
				}
			}
			result = s
		}
		changed = s
		return tx.Commit()
	}
	if err := run(); err != nil {
		for _, id := range copies {
			_ = a.erase(id)
		}
		var p problem
		if errors.As(err, &p) {
			reject(w, p.code, p.text)
		} else {
			reject(w, 500, "일정 처리에 실패했습니다. 저장 공간과 첨부파일을 확인하세요")
		}
		return
	}
	for _, id := range o.eraseIDs {
		_ = a.erase(id)
	}
	if changed.ID != "" {
		a.signalCalendar(changed.Owner, changed.Channel)
	}
	if o.channel != "" {
		a.notifyChannel(o.channel)
	}
	reply(w, 200, result)
}

func (a *app) notifySchedule(id string) {
	var owner, cid string
	if a.db.QueryRow("select owner_id,coalesce(channel_id,'') from schedules where id=?", id).Scan(&owner, &cid) == nil {
		a.signalCalendar(owner, cid)
	}
}
func (a *app) signalCalendar(owner, cid string) {
	users := map[string]bool{}
	if cid == "" {
		users[owner] = true
	} else {
		rows, e := a.db.Query("select user_id from channel_members where channel_id=?", cid)
		if e != nil {
			return
		}
		defer rows.Close()
		for rows.Next() {
			var uid string
			if rows.Scan(&uid) == nil {
				users[uid] = true
			}
		}
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	for p := range a.sockets {
		if users[p.uid] {
			select {
			case p.schedule <- struct{}{}:
			default:
			}
		}
	}
}
