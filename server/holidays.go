package main

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"golang.org/x/text/unicode/norm"
)

const holidayLimit = 500

type holidayInput struct {
	Date   *string `json:"date"`
	Name   *string `json:"name"`
	Kind   *string `json:"kind"`
	Annual *bool   `json:"annual"`
}

// Omission is used for PATCH, but an explicit null is not a value of any of
// these four fields. Preserve the API's unknown-field rejection as well.
func (i *holidayInput) UnmarshalJSON(data []byte) error {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil || fields == nil {
		return invalid
	}
	for _, raw := range fields {
		if bytes.Equal(raw, []byte("null")) {
			return invalid
		}
	}
	type plain holidayInput
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	return dec.Decode((*plain)(i))
}

type customHoliday struct {
	ID        string `json:"id"`
	Date      string `json:"date"`
	Name      string `json:"name"`
	Kind      string `json:"kind"`
	Annual    bool   `json:"annual"`
	CreatedBy string `json:"created_by"`
	UpdatedBy string `json:"updated_by"`
	CreatedAt int64  `json:"created_at"`
	UpdatedAt int64  `json:"updated_at"`
}

const holidayColumns = "id,date,name,kind,annual,created_by,updated_by,created_at,updated_at"
const holidaySelect = "id,date,lt_dec(name),kind,annual,created_by,updated_by,created_at,updated_at"

func scanHoliday(row calendarScanner) (customHoliday, error) {
	var h customHoliday
	err := row.Scan(&h.ID, &h.Date, &h.Name, &h.Kind, &h.Annual, &h.CreatedBy, &h.UpdatedBy, &h.CreatedAt, &h.UpdatedAt)
	return h, err
}

func (h *customHoliday) apply(i holidayInput) error {
	if i.Date != nil {
		h.Date = *i.Date
	}
	if i.Name != nil {
		h.Name = *i.Name
	}
	if i.Kind != nil {
		h.Kind = *i.Kind
	}
	if i.Annual != nil {
		h.Annual = *i.Annual
	}
	date, err := time.Parse("2006-01-02", h.Date)
	if err != nil || date.Format("2006-01-02") != h.Date || date.Year() < 1900 || date.Year() > 2100 {
		return problem{400, "날짜를 확인하세요 (1900~2100년)."}
	}
	// Reject control characters before trimming (including trailing newlines).
	if strings.IndexFunc(h.Name, unicode.IsControl) >= 0 || strings.ContainsAny(h.Name, "\u2028\u2029") {
		return invalid
	}
	h.Name = norm.NFC.String(strings.TrimSpace(h.Name))
	if h.Name == "" || utf8.RuneCountInString(h.Name) > 60 {
		return invalid
	}
	if h.Kind != "holiday" && h.Kind != "observance" {
		return invalid
	}
	return nil
}

func (a *app) holidays(w http.ResponseWriter, r *http.Request, parts []string, user account, key string, i holidayInput) {
	list := len(parts) == 1 && r.Method == "GET"
	create := len(parts) == 1 && r.Method == "POST"
	edit := len(parts) == 2 && r.Method == "PATCH"
	remove := len(parts) == 2 && r.Method == "DELETE"
	if !list && !create && !edit && !remove {
		reject(w, missing.code, missing.text)
		return
	}
	var result any
	run := func() error {
		tx, err := a.db.BeginTx(r.Context(), nil)
		if err != nil {
			return err
		}
		defer tx.Rollback()
		// Recheck session and current role in the write transaction: the
		// role may have changed since the API middleware read it.
		var role string
		err = tx.QueryRow(`select u.role from sessions s join users u on u.id=s.user_id
where s.token_hash=? and s.user_id=? and s.expires_at>unixepoch() and u.is_active=1 and u.must_change_password=0`, key, user.Id).Scan(&role)
		if errors.Is(err, sql.ErrNoRows) {
			return problem{401, "로그인이 필요합니다"}
		}
		if err != nil {
			return err
		}
		if list {
			rows, err := tx.Query("select " + holidaySelect + " from custom_holidays order by annual desc,date asc,id asc")
			if err != nil {
				return err
			}
			defer rows.Close()
			items := []customHoliday{}
			for rows.Next() {
				h, err := scanHoliday(rows)
				if err != nil {
					return err
				}
				items = append(items, h)
			}
			result = items
			return rows.Err()
		}
		if role != "admin" {
			return problem{403, "관리자만 공휴일·기념일을 관리할 수 있습니다."}
		}
		var h customHoliday
		if create {
			var count int
			if err = tx.QueryRow("select count(*) from custom_holidays").Scan(&count); err != nil {
				return err
			}
			if count >= holidayLimit {
				return problem{400, "공휴일·기념일은 최대 500개까지 등록할 수 있습니다."}
			}
			h.ID, h.CreatedBy, h.CreatedAt = uuid.NewString(), user.Id, time.Now().UnixMilli()
		} else {
			id, err := uuid.Parse(parts[1])
			if err != nil || id.String() != parts[1] {
				return invalid
			}
			h, err = scanHoliday(tx.QueryRow("select "+holidaySelect+" from custom_holidays where id=?", id.String()))
			if errors.Is(err, sql.ErrNoRows) {
				return missing
			}
			if err != nil {
				return err
			}
		}
		if remove {
			if _, err = tx.Exec("delete from custom_holidays where id=?", h.ID); err != nil {
				return err
			}
			result = M{"ok": true}
			return tx.Commit()
		}
		if err = h.apply(i); err != nil {
			return err
		}
		h.UpdatedBy, h.UpdatedAt = user.Id, time.Now().UnixMilli()
		if create {
			_, err = tx.Exec("insert into custom_holidays("+holidayColumns+") values(?,?,lt_enc(?),?,?,?,?,?,?)",
				h.ID, h.Date, h.Name, h.Kind, h.Annual, h.CreatedBy, h.UpdatedBy, h.CreatedAt, h.UpdatedAt)
		} else {
			_, err = tx.Exec("update custom_holidays set date=?,name=lt_enc(?),kind=?,annual=?,updated_by=?,updated_at=? where id=?",
				h.Date, h.Name, h.Kind, h.Annual, h.UpdatedBy, h.UpdatedAt, h.ID)
		}
		if err != nil {
			return err
		}
		result = h
		return tx.Commit()
	}
	if err := run(); err != nil {
		var p problem
		if errors.As(err, &p) {
			reject(w, p.code, p.text)
		} else {
			reject(w, 500, "공휴일·기념일 처리에 실패했습니다.")
		}
		return
	}
	if !list {
		// Custom holidays are shared across all calendars. Coalesce refresh
		// notifications and broadcast only after the committed change.
		a.mu.Lock()
		for p := range a.sockets {
			select {
			case p.schedule <- struct{}{}:
			default:
			}
		}
		a.mu.Unlock()
	}
	reply(w, 200, result)
}
