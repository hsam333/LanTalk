package main

import (
	"encoding/json"
	"net/http"
	"net/url"
	"unicode/utf8"

	"github.com/google/uuid"
)

type runbookStepSpec struct {
	ID       string `json:"id"`
	Title    string `json:"title"`
	Guide    string `json:"guide"`
	Evidence bool   `json:"require_evidence"`
	Signoff  bool   `json:"require_signoff"`
}

func (s *runbookStepSpec) UnmarshalJSON(raw []byte) error {
	type fields runbookStepSpec
	return (&teamJSON{(*fields)(s)}).UnmarshalJSON(raw)
}

type templateFields struct {
	Title       *string            `json:"title"`
	Category    *string            `json:"category"`
	Description *string            `json:"description"`
	Steps       *[]runbookStepSpec `json:"steps"`
}

type templateCreate struct {
	templateFields
	Scope   string `json:"scope"`
	Channel string `json:"channel_id"`
}

type runCreate struct {
	TemplateID string  `json:"template_id"`
	Title      *string `json:"title"`
	Summary    *string `json:"summary_note"`
}

type runPatch struct {
	Title   *string `json:"title"`
	Summary *string `json:"summary_note"`
	Status  *string `json:"status"`
}

func runbookPayload(method string, p []string) any {
	if p[0] == "runbook-templates" {
		if method == "POST" && len(p) == 1 {
			return &templateCreate{}
		}
		if method == "PATCH" && len(p) == 2 {
			return &templateFields{}
		}
	} else {
		switch {
		case method == "POST" && len(p) == 1:
			return &runCreate{}
		case method == "PATCH" && len(p) == 2:
			return &runPatch{}
		case method == "POST" && len(p) == 3 && p[2] == "share":
			return &summaryShare{}
		case method == "PATCH" && len(p) == 4 && p[2] == "steps":
			return &stepPatch{}
		case method == "POST" && len(p) == 5 && p[2] == "steps" && p[4] == "signoff":
			return &stepApproval{}
		}
	}
	return &struct{}{}
}

func validateRunbookText(title, note *string) error {
	if title != nil {
		v, ok := teamTitle(*title, 200)
		if !ok {
			return invalid
		}
		*title = v
	}
	if note != nil && utf8.RuneCountInString(*note) > 4000 {
		return invalid
	}
	return nil
}

func (b *templateFields) validate() error {
	if *b == (templateFields{}) || b.Category != nil && utf8.RuneCountInString(*b.Category) > 60 {
		return invalid
	}
	if err := validateRunbookText(b.Title, b.Description); err != nil {
		return err
	}
	if b.Steps != nil {
		if len(*b.Steps) < 1 || len(*b.Steps) > 50 {
			return invalid
		}
		seen := map[string]bool{}
		for i := range *b.Steps {
			s := &(*b.Steps)[i]
			if !teamItemID(s.ID, seen) {
				return invalid
			}
			if err := validateRunbookText(&s.Title, &s.Guide); err != nil {
				return err
			}
		}
	}
	return nil
}

// The caller's session and role have already been refreshed inside teamAPI's
// transaction. A channel creator loses access on leaving, even as an admin.
func (o *teamOp) runbookAccess(template bool, id string) (creator, status string, err error) {
	query := "select creator_id,scope,coalesce(channel_id,''),status from runbook_runs where id=?"
	if template {
		query = "select creator_id,scope,coalesce(channel_id,''),'' from runbook_templates where id=?"
	}
	err = o.tx.QueryRow(query, id).Scan(&creator, &o.scope, &o.cid, &status)
	if err != nil {
		return
	}
	if o.scope == "personal" && creator != o.user.Id {
		return "", "", forbidden
	}
	return creator, status, o.destination(o.scope, o.cid)
}

const runbookVisibility = `
 join users u on u.id=b.creator_id join users v on v.id=b.updated_by
 left join channels c on c.id=b.channel_id left join channel_members cm on cm.channel_id=c.id and cm.user_id=?1
 where ((b.scope='personal' and b.creator_id=?1) or (b.scope='channel' and c.type!='D' and cm.user_id is not null))
 and (?2='' or b.id=?2) and (?3='' or b.scope=?3) and (?4='' or b.channel_id=?4)`

const runbookColumns = `b.id,b.scope,b.channel_id,coalesce(lt_dec(c.name),'') channel_name,
 b.creator_id,u.display_name creator_name,b.updated_by,v.display_name updated_by_name,b.updated_at,
 lt_dec(b.title) title,lt_dec(b.category) category`

func (o *teamOp) templates(q url.Values) ([]M, error) {
	extra := ""
	if o.runbookID != "" {
		extra = ",lt_dec(b.steps_json) steps"
	}
	return o.rows("select "+runbookColumns+`,lt_dec(b.description) description,b.created_at,
 json_array_length(lt_dec(b.steps_json)) step_count`+extra+" from runbook_templates b"+runbookVisibility+
		" order by b.updated_at desc,b.id", o.user.Id, o.runbookID, q.Get("scope"), q.Get("channel_id"))
}

func (o *teamOp) templateDetail(body any) (M, error) {
	switch b := body.(type) {
	case *templateCreate:
		o.scope, o.cid = b.Scope, b.Channel
		if err := o.destination(o.scope, o.cid); err != nil {
			return nil, err
		}
		if b.Title == nil || b.Steps == nil {
			return nil, invalid
		}
		if err := b.validate(); err != nil {
			return nil, err
		}
		o.runbookID = uuid.NewString()
		res, err := o.tx.Exec(`insert into runbook_templates(id,scope,channel_id,creator_id,updated_by,title,category,description,steps_json,created_at,updated_at)
 select ?1,?2,nullif(?3,''),?4,?4,lt_enc(?5),lt_enc(coalesce(?6,'')),lt_enc(coalesce(?7,'')),lt_enc(?8),?9,?9
 where (select count(*) from runbook_templates where scope=?2 and channel_id is nullif(?3,'') and (scope='channel' or creator_id=?4))<100`,
			o.runbookID, o.scope, o.cid, o.user.Id, b.Title, b.Category, b.Description, teamJSONArray(b.Steps), o.now)
		if err != nil {
			return nil, err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return nil, problem{409, "템플릿은 영역당 최대 100개까지 등록할 수 있습니다."}
		}
	case *templateFields:
		if err := b.validate(); err != nil {
			return nil, err
		}
		_, err := o.tx.Exec(`update runbook_templates set title=coalesce(lt_enc(?),title),category=coalesce(lt_enc(?),category),
 description=coalesce(lt_enc(?),description),steps_json=coalesce(lt_enc(?),steps_json),updated_by=?,updated_at=? where id=?`,
			b.Title, b.Category, b.Description, teamJSONArray(b.Steps), o.user.Id, o.now, o.runbookID)
		if err != nil {
			return nil, err
		}
	}
	rows, err := o.templates(nil)
	if err != nil {
		return nil, err
	}
	if len(rows) != 1 {
		return nil, missing
	}
	rows[0]["steps"] = json.RawMessage(rows[0]["steps"].(string))
	return rows[0], nil
}

func (o *teamOp) runbookRequest(r *http.Request, p []string, body any) (any, error) {
	template := p[0] == "runbook-templates"
	o.kind = "runbook_change"
	if len(p) == 1 {
		switch r.Method {
		case "GET":
			q, err := teamFilters(r, "personal")
			if err != nil {
				return nil, err
			}
			if template {
				return o.templates(q)
			}
			return o.runs(q)
		case "POST":
			if template {
				return o.templateDetail(body)
			}
			if err := o.startRun(body.(*runCreate)); err != nil {
				return nil, err
			}
			return o.runDetail()
		}
		return nil, missing
	}
	o.runbookID = p[1]
	creator, status, err := o.runbookAccess(template, p[1])
	if err != nil {
		return nil, err
	}
	if len(p) == 2 && r.Method == "DELETE" {
		if creator != o.user.Id && o.user.Role != "admin" {
			return nil, forbidden
		}
		if template {
			_, err = o.tx.Exec("delete from runbook_templates where id=?", p[1])
		} else {
			if err = o.eraseRunbookFiles(p[1], ""); err != nil {
				return nil, err
			}
			_, err = o.tx.Exec("delete from runbook_runs where id=?", p[1])
		}
		return M{"ok": true}, err
	}
	if template {
		if len(p) != 2 || r.Method != "GET" && r.Method != "PATCH" {
			return nil, missing
		}
		return o.templateDetail(body)
	}
	switch {
	case len(p) == 2 && r.Method == "GET":
	case len(p) == 2 && r.Method == "PATCH":
		if err = o.patchRun(body.(*runPatch)); err != nil {
			return nil, err
		}
	case len(p) == 3 && p[2] == "export" && r.Method == "GET":
		q, e := url.ParseQuery(r.URL.RawQuery)
		if e != nil || len(q) != 1 || len(q["format"]) != 1 || q.Get("format") != "docx" {
			return nil, invalid
		}
	case len(p) == 3 && p[2] == "share" && r.Method == "POST":
		o.kind = ""
		return o.shareRun(body.(*summaryShare))
	case len(p) == 4 && p[2] == "steps" && validTeamID(p[3]) && r.Method == "PATCH",
		len(p) == 5 && p[2] == "steps" && validTeamID(p[3]) && p[4] == "signoff" && r.Method == "POST":
		return o.updateRunStep(status, p[3], body)
	default:
		return nil, missing
	}
	return o.runDetail()
}
