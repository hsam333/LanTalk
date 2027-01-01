package main

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
)

type meetingAgenda struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	Done  bool   `json:"done"`
	Notes string `json:"notes"`
}
type meetingDecision struct {
	ID    string `json:"id"`
	Text  string `json:"text"`
	Owner string `json:"owner_id"`
}

// Keep the same strict field rules inside arrays as at the request root.
func (x *meetingAgenda) UnmarshalJSON(raw []byte) error {
	type fields meetingAgenda
	return (&teamJSON{(*fields)(x)}).UnmarshalJSON(raw)
}

func (x *meetingDecision) UnmarshalJSON(raw []byte) error {
	type fields meetingDecision
	return (&teamJSON{(*fields)(x)}).UnmarshalJSON(raw)
}

type meetingFields struct {
	Title     *string            `json:"title"`
	Date      *string            `json:"meeting_date"`
	Start     *string            `json:"start_time"`
	End       *string            `json:"end_time"`
	Status    *string            `json:"status"`
	Attendees *[]string          `json:"attendees"`
	Agenda    *[]meetingAgenda   `json:"agenda"`
	Decisions *[]meetingDecision `json:"decisions"`
	Notes     *string            `json:"notes"`
}
type meetingCreate struct {
	meetingFields
	Scope   string `json:"scope"`
	Channel string `json:"channel_id"`
}
type summaryShare struct {
	Channel   string `json:"channel_id"`
	RequestID string `json:"client_request_id"`
}

func meetingPayload(method string, p []string) any {
	switch {
	case method == "POST" && len(p) == 1:
		return &meetingCreate{}
	case method == "PATCH" && len(p) == 2:
		return &meetingFields{}
	case method == "POST" && len(p) == 3 && p[2] == "actions":
		return &actionFields{}
	case method == "PATCH" && len(p) == 4 && p[2] == "actions":
		return &actionPatch{}
	case method == "POST" && len(p) == 3 && p[2] == "share":
		return &summaryShare{}
	}
	return &struct{}{}
}

func meetingDate(s string) bool {
	d, err := time.Parse(time.DateOnly, s)
	return err == nil && d.Year() >= 1970 && d.Year() <= 2100
}
func meetingStatus(s string) bool { return s == "scheduled" || s == "in_progress" || s == "completed" }

func teamItemID(id string, seen map[string]bool) bool {
	if seen[id] || strings.TrimSpace(id) == "" || len(id) > 128 {
		return false
	}
	seen[id] = true
	return true
}

func (o *teamOp) validateMeeting(b *meetingFields, start, end string) error {
	if *b == (meetingFields{}) ||
		b.Date != nil && !meetingDate(*b.Date) ||
		b.Status != nil && !meetingStatus(*b.Status) ||
		b.Notes != nil && utf8.RuneCountInString(*b.Notes) > 32000 {
		return invalid
	}
	if b.Title != nil {
		title, ok := teamTitle(*b.Title, 200)
		if !ok {
			return invalid
		}
		b.Title = &title
	}
	if b.Start != nil {
		start = *b.Start
	}
	if b.End != nil {
		end = *b.End
	}
	for _, s := range []string{start, end} {
		if s != "" {
			if _, err := time.Parse("15:04", s); err != nil || len(s) != 5 {
				return invalid
			}
		}
	}
	if start != "" && end != "" && end <= start {
		return invalid
	}
	users := map[string]bool{}
	if b.Attendees != nil {
		if len(*b.Attendees) > 100 {
			return invalid
		}
		for _, id := range *b.Attendees {
			if !teamItemID(id, users) {
				return invalid
			}
		}
	}
	if b.Agenda != nil {
		if len(*b.Agenda) > 100 {
			return invalid
		}
		seen := map[string]bool{}
		for i := range *b.Agenda {
			item := &(*b.Agenda)[i]
			title, ok := teamTitle(item.Title, 200)
			if !ok || !teamItemID(item.ID, seen) || utf8.RuneCountInString(item.Notes) > 2000 {
				return invalid
			}
			item.Title = title
		}
	}
	if b.Decisions != nil {
		if len(*b.Decisions) > 100 {
			return invalid
		}
		seen := map[string]bool{}
		for _, item := range *b.Decisions {
			if !teamItemID(item.ID, seen) || strings.TrimSpace(item.Text) == "" || utf8.RuneCountInString(item.Text) > 500 {
				return invalid
			}
			if item.Owner != "" {
				users[item.Owner] = true
			}
		}
	}
	for id := range users {
		if err := o.validateTask(&taskFields{Assignee: &id}); err != nil {
			return err
		}
	}
	return nil
}

// A nil patch field leaves its encrypted column intact.
func teamJSONArray[T any](items *[]T) *string {
	if items == nil {
		return nil
	}
	raw, _ := json.Marshal(*items)
	s := string(raw)
	return &s
}

func (o *teamOp) createMeeting(b *meetingCreate) error {
	o.scope, o.cid = b.Scope, b.Channel
	if err := o.destination(o.scope, o.cid); err != nil {
		return err
	}
	if b.Title == nil || b.Date == nil {
		return invalid
	}
	if err := o.validateMeeting(&b.meetingFields, "", ""); err != nil {
		return err
	}
	o.meetingID = uuid.NewString()
	res, err := o.tx.Exec(`insert into meetings(id,scope,channel_id,creator_id,updated_by,title,meeting_date,start_time,end_time,status,
 attendees_json,agenda_json,decisions_json,notes,created_at,updated_at)
 select ?1,?2,nullif(?3,''),?4,?4,lt_enc(?5),?6,coalesce(?7,''),coalesce(?8,''),coalesce(?9,'scheduled'),
 lt_enc(coalesce(?10,'[]')),lt_enc(coalesce(?11,'[]')),lt_enc(coalesce(?12,'[]')),lt_enc(coalesce(?13,'')),?14,?14
 where (select count(*) from meetings where scope=?2 and channel_id is nullif(?3,'') and (scope='channel' or creator_id=?4))<300`,
		o.meetingID, o.scope, o.cid, o.user.Id, b.Title, b.Date, b.Start, b.End, b.Status, teamJSONArray(b.Attendees), teamJSONArray(b.Agenda), teamJSONArray(b.Decisions), b.Notes, o.now)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return problem{409, "회의는 영역당 최대 300개까지 등록할 수 있습니다."}
	}
	return nil
}

func (o *teamOp) patchMeeting(b *meetingFields, start, end string) error {
	if err := o.validateMeeting(b, start, end); err != nil {
		return err
	}
	_, err := o.tx.Exec(`update meetings set title=coalesce(lt_enc(?),title),meeting_date=coalesce(?,meeting_date),
 start_time=coalesce(?,start_time),end_time=coalesce(?,end_time),status=coalesce(?,status),
 attendees_json=coalesce(lt_enc(?),attendees_json),agenda_json=coalesce(lt_enc(?),agenda_json),
 decisions_json=coalesce(lt_enc(?),decisions_json),notes=coalesce(lt_enc(?),notes),updated_by=?,updated_at=? where id=?`,
		b.Title, b.Date, b.Start, b.End, b.Status, teamJSONArray(b.Attendees), teamJSONArray(b.Agenda), teamJSONArray(b.Decisions), b.Notes, o.user.Id, o.now, o.meetingID)
	return err
}

func (o *teamOp) listMeetings(r *http.Request) ([]M, error) {
	q, err := teamFilters(r, "personal")
	if err != nil {
		return nil, err
	}
	from, to, status := q.Get("from"), q.Get("to"), q.Get("status")
	if len(q["from"]) > 1 || len(q["to"]) > 1 || len(q["status"]) > 1 ||
		from != "" && !meetingDate(from) || to != "" && (!meetingDate(to) || from > to) ||
		status != "" && !meetingStatus(status) {
		return nil, invalid
	}
	return o.meetings(q)
}

func (o *teamOp) meetings(q url.Values) ([]M, error) {
	projection := `json_array_length(lt_dec(b.attendees_json)) attendee_count,
 json_array_length(lt_dec(b.agenda_json)) agenda_count,json_array_length(lt_dec(b.decisions_json)) decision_count`
	if o.meetingID != "" {
		projection = `lt_dec(b.attendees_json) attendees,lt_dec(b.agenda_json) agenda,lt_dec(b.decisions_json) decisions,lt_dec(b.notes) notes`
	}
	return o.rows(`select b.id,b.scope,b.channel_id,coalesce(lt_dec(c.name),'') channel_name,b.creator_id,u.display_name creator_name,
 b.updated_by,v.display_name updated_by_name,lt_dec(b.title) title,b.meeting_date,b.start_time,b.end_time,b.status,b.created_at,b.updated_at,
 (select count(*) from meeting_actions where meeting_id=b.id) action_count,
 (select count(task_id) from meeting_actions where meeting_id=b.id) linked_action_count,`+projection+`
 from meetings b join users u on u.id=b.creator_id join users v on v.id=b.updated_by
 left join channels c on c.id=b.channel_id left join channel_members m on m.channel_id=c.id and m.user_id=?1
 where ((b.scope='personal' and b.creator_id=?1) or (b.scope='channel' and c.type!='D' and m.user_id is not null))
 and (?2='' or b.id=?2) and (?3='' or b.scope=?3) and (?4='' or b.channel_id=?4)
 and (?5='' or b.meeting_date>=?5) and (?6='' or b.meeting_date<=?6) and (?7='' or b.status=?7)
 order by b.meeting_date desc,b.start_time,b.updated_at desc,b.id`, o.user.Id, o.meetingID, q.Get("scope"), q.Get("channel_id"), q.Get("from"), q.Get("to"), q.Get("status"))
}

func (o *teamOp) meetingDetail() (M, error) {
	rows, err := o.meetings(nil)
	if err != nil {
		return nil, err
	}
	if len(rows) != 1 {
		return nil, missing
	}
	m := rows[0]
	people, err := o.rows(`select u.id,u.display_name from json_each(?) j join users u on u.id=j.value order by j.key`, m["attendees"])
	if err != nil {
		return nil, err
	}
	var agenda []meetingAgenda
	var decisions []meetingDecision
	if err = json.Unmarshal([]byte(m["agenda"].(string)), &agenda); err != nil {
		return nil, err
	}
	if err = json.Unmarshal([]byte(m["decisions"].(string)), &decisions); err != nil {
		return nil, err
	}
	m["attendees"], m["agenda"], m["decisions"] = people, agenda, decisions
	m["attendee_count"], m["agenda_count"], m["decision_count"] = len(people), len(agenda), len(decisions)
	m["actions"], err = o.meetingActions("")
	return m, err
}

func (o *teamOp) shareMeeting(b *summaryShare) (M, error) {
	var title, date, status string
	var count int
	err := o.tx.QueryRow(`select lt_dec(title),meeting_date,status,(select count(*) from meeting_actions where meeting_id=meetings.id) from meetings where id=?`, o.meetingID).Scan(&title, &date, &status, &count)
	if err != nil {
		return nil, err
	}
	return o.shareSummary(b, fmt.Sprintf("[회의] %s\n%s · %s · 후속 업무 %d건", title, date, meetingLabels[status], count))
}

func (o *teamOp) shareSummary(b *summaryShare, message string) (M, error) {
	if o.scope == "channel" {
		if b.Channel != "" && b.Channel != o.cid {
			return nil, forbidden
		}
		b.Channel = o.cid
	}
	if b.Channel == "" {
		return nil, invalid
	}
	ch, _, err := o.memberChannel(b.Channel)
	if err != nil {
		return nil, err
	}
	if b.RequestID == "" {
		b.RequestID = rand.Text()
	}
	o.input = input{RequestID: b.RequestID, Message: message}
	post, err := ch.send()
	if err != nil {
		return nil, err
	}
	return M{"post_id": post.(M)["id"], "channel_id": b.Channel}, nil
}

func (o *teamOp) meetingRequest(r *http.Request, p []string, body any) (any, error) {
	if len(p) == 1 && r.Method == "GET" {
		return o.listMeetings(r)
	}
	o.kind = "meeting_change"
	if len(p) == 1 {
		if r.Method != "POST" {
			return nil, missing
		}
		if err := o.createMeeting(body.(*meetingCreate)); err != nil {
			return nil, err
		}
		return o.meetingDetail()
	}
	o.meetingID = p[1]
	var creator, start, end string
	err := o.tx.QueryRow("select scope,coalesce(channel_id,''),creator_id,start_time,end_time from meetings where id=?", o.meetingID).Scan(&o.scope, &o.cid, &creator, &start, &end)
	if err != nil {
		return nil, err
	}
	if o.scope == "personal" && creator != o.user.Id {
		return nil, forbidden
	}
	if err = o.destination(o.scope, o.cid); err != nil {
		return nil, err
	}
	switch {
	case len(p) == 2 && r.Method == "GET":
	case len(p) == 2 && r.Method == "PATCH":
		if err = o.patchMeeting(body.(*meetingFields), start, end); err != nil {
			return nil, err
		}
	case len(p) == 2 && r.Method == "DELETE":
		if creator != o.user.Id && o.user.Role != "admin" {
			return nil, forbidden
		}
		_, err = o.tx.Exec("delete from meetings where id=?", o.meetingID)
		return M{"ok": true}, err
	case len(p) == 3 && p[2] == "share" && r.Method == "POST":
		o.kind = ""
		return o.shareMeeting(body.(*summaryShare))
	case len(p) == 3 && p[2] == "export" && r.Method == "GET":
		q, e := url.ParseQuery(r.URL.RawQuery)
		if e != nil || len(q) != 1 || len(q["format"]) != 1 || q.Get("format") != "docx" {
			return nil, invalid
		}
	case len(p) >= 3 && p[2] == "actions":
		return o.actionRequest(r.Method, p, body)
	default:
		return nil, missing
	}
	return o.meetingDetail()
}
