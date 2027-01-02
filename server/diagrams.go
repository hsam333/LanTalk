package main

import (
	"encoding/json"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
)

type diagramFields struct {
	Title *string `json:"title"`
	Kind  *string `json:"kind"`
	Data  *string `json:"data_json"`
}

type diagramCreate struct {
	diagramFields
	Scope   string `json:"scope"`
	Channel string `json:"channel_id"`
}

func validDiagramKind(s string) bool {
	return s == "flowchart" || s == "mindmap" || s == "erd"
}

// The renderer owns geometry and node semantics. Enforce the server's
// byte and graph size contract independently of client-side validation.
func validDiagramData(s string) bool {
	if len(s) > 1<<20 || !utf8.ValidString(s) || !json.Valid([]byte(s)) {
		return false
	}
	dec := json.NewDecoder(strings.NewReader(s))
	tok, err := dec.Token()
	if err != nil || tok != json.Delim('{') {
		return false
	}
	seen := map[string]bool{}
	for dec.More() {
		tok, err = dec.Token()
		if err != nil {
			return false
		}
		key := tok.(string)
		// Avoid duplicate properties with different limits or parser behavior.
		if seen[key] {
			return false
		}
		seen[key] = true
		var raw json.RawMessage
		if err = dec.Decode(&raw); err != nil {
			return false
		}
		limit := 0
		switch key {
		case "nodes":
			limit = 300
		case "edges":
			limit = 600
		}
		if limit != 0 {
			if len(raw) == 0 || raw[0] != '[' {
				return false
			}
			var items []json.RawMessage
			if err = json.Unmarshal(raw, &items); err != nil || len(items) > limit {
				return false
			}
		}
	}
	return true // json.Valid already checked the closing brace and trailing input.
}

func (b *diagramFields) validate() error {
	if *b == (diagramFields{}) || b.Kind != nil && !validDiagramKind(*b.Kind) || b.Data != nil && !validDiagramData(*b.Data) {
		return invalid
	}
	if b.Title != nil {
		title, ok := teamTitle(*b.Title, 120)
		if !ok {
			return invalid
		}
		b.Title = &title
	}
	return nil
}

func (o *teamOp) diagrams(id, scope, cid, kind string) ([]M, error) {
	extra := ""
	if id != "" {
		extra = ",lt_dec(b.data_json) data_json"
	}
	return o.rows(`select b.id,b.scope,b.channel_id,coalesce(lt_dec(c.name),'') channel_name,
 b.kind,b.creator_id,u.display_name creator_name,b.updated_by,v.display_name updated_by_name,
 lt_dec(b.title) title,b.created_at,b.updated_at`+extra+`
 from diagrams b join users u on u.id=b.creator_id join users v on v.id=b.updated_by
 left join channels c on c.id=b.channel_id left join channel_members m on m.channel_id=c.id and m.user_id=?1
 where ((b.scope='personal' and b.creator_id=?1) or (b.scope='channel' and c.type!='D' and m.user_id is not null))
 and (?2='' or b.id=?2) and (?3='' or b.scope=?3) and (?4='' or b.channel_id=?4) and (?5='' or b.kind=?5)
 order by b.updated_at desc,b.id desc`, o.user.Id, id, scope, cid, kind)
}

func (o *teamOp) createDiagram(b *diagramCreate) error {
	o.scope, o.cid = b.Scope, b.Channel
	if err := o.destination(o.scope, o.cid); err != nil {
		return err
	}
	if b.Title == nil || b.Data == nil {
		return invalid
	}
	if err := b.validate(); err != nil {
		return err
	}
	o.diagramID = uuid.NewString()
	res, err := o.tx.Exec(`insert into diagrams(id,scope,channel_id,kind,creator_id,updated_by,title,data_json,created_at,updated_at)
 select ?1,?2,nullif(?3,''),coalesce(?4,'flowchart'),?5,?5,lt_enc(?6),lt_enc(?7),?8,?8
 where (select count(*) from diagrams where scope=?2 and channel_id is nullif(?3,'') and (scope='channel' or creator_id=?5))<100`,
		o.diagramID, o.scope, o.cid, b.Kind, o.user.Id, b.Title, b.Data, o.now)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return problem{409, "다이어그램은 영역당 최대 100개까지 저장할 수 있습니다."}
	}
	return nil
}

func (o *teamOp) diagramRequest(r *http.Request, p []string, body any) (any, error) {
	if len(p) == 1 {
		switch r.Method {
		case "GET":
			q, err := teamFilters(r, "personal")
			if err != nil {
				return nil, err
			}
			kind := q.Get("kind")
			if len(q["kind"]) > 1 || kind != "" && !validDiagramKind(kind) {
				return nil, invalid
			}
			return o.diagrams("", q.Get("scope"), q.Get("channel_id"), kind)
		case "POST":
			if err := o.createDiagram(body.(*diagramCreate)); err != nil {
				return nil, err
			}
		default:
			return nil, missing
		}
	} else if len(p) == 2 {
		o.diagramID = p[1]
		var creator string
		err := o.tx.QueryRow("select scope,coalesce(channel_id,''),creator_id from diagrams where id=?", o.diagramID).Scan(&o.scope, &o.cid, &creator)
		if err != nil {
			return nil, err
		}
		if o.scope == "personal" && creator != o.user.Id {
			return nil, forbidden
		}
		if err = o.destination(o.scope, o.cid); err != nil {
			return nil, err
		}
		switch r.Method {
		case "GET":
		case "PATCH":
			b := body.(*diagramFields)
			if err = b.validate(); err != nil {
				return nil, err
			}
			_, err = o.tx.Exec(`update diagrams set title=coalesce(lt_enc(?),title),kind=coalesce(?,kind),data_json=coalesce(lt_enc(?),data_json),
 updated_by=?,updated_at=? where id=?`, b.Title, b.Kind, b.Data, o.user.Id, o.now, o.diagramID)
			if err != nil {
				return nil, err
			}
		case "DELETE":
			if creator != o.user.Id && o.user.Role != "admin" {
				return nil, forbidden
			}
			_, err = o.tx.Exec("delete from diagrams where id=?", o.diagramID)
			return M{"ok": true}, err
		default:
			return nil, missing
		}
	} else {
		return nil, missing
	}
	rows, err := o.diagrams(o.diagramID, "", "", "")
	if err != nil {
		return nil, err
	}
	if len(rows) != 1 {
		return nil, missing
	}
	return rows[0], nil
}
