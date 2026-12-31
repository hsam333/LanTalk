package main

import (
	"encoding/json"
	"net/http"
	"strings"

	"github.com/google/uuid"
)

type boardFields struct {
	Title *string `json:"title"`
	Data  *string `json:"data_json"`
}
type boardCreate struct {
	boardFields
	Scope   string `json:"scope"`
	Channel string `json:"channel_id"`
}

func (b *boardFields) validate() error {
	if b.Title == nil && b.Data == nil {
		return invalid
	}
	if b.Title != nil {
		title, ok := teamTitle(*b.Title, 120)
		if !ok {
			return invalid
		}
		b.Title = &title
	}
	if b.Data != nil {
		if len(*b.Data) > 1<<20 || !strings.HasPrefix(strings.TrimSpace(*b.Data), "{") || !json.Valid([]byte(*b.Data)) {
			return invalid
		}
	}
	return nil
}

// List summaries never decrypt the canvas. Detail reads and writes use the
// same membership snapshot, including when a creator has left the channel.
func (o *teamOp) boards(id, scope, cid string) ([]M, error) {
	data := ""
	if id != "" {
		data = ",lt_dec(b.data_json) data_json"
	}
	return o.rows(`select b.id,b.scope,b.channel_id,coalesce(lt_dec(c.name),'') channel_name,
 b.creator_id,u.display_name creator_name,b.updated_by,v.display_name updated_by_name,
 lt_dec(b.title) title,b.created_at,b.updated_at`+data+`
 from whiteboards b join users u on u.id=b.creator_id join users v on v.id=b.updated_by
 left join channels c on c.id=b.channel_id left join channel_members m on m.channel_id=c.id and m.user_id=?1
 where ((b.scope='personal' and b.creator_id=?1) or (b.scope='channel' and c.type!='D' and m.user_id is not null))
 and (?2='' or b.id=?2) and (?3='' or b.scope=?3) and (?4='' or b.channel_id=?4)
 order by b.updated_at desc,b.id desc`, o.user.Id, id, scope, cid)
}

func (o *teamOp) createBoard(b *boardCreate) (string, error) {
	o.scope, o.cid = b.Scope, b.Channel
	if err := o.destination(o.scope, o.cid); err != nil {
		return "", err
	}
	if b.Title == nil || b.Data == nil {
		return "", invalid
	}
	if err := b.validate(); err != nil {
		return "", err
	}
	id := uuid.NewString()
	res, err := o.tx.Exec(`insert into whiteboards(id,scope,channel_id,creator_id,updated_by,title,data_json,created_at,updated_at)
 select ?1,?2,nullif(?3,''),?4,?4,lt_enc(?5),lt_enc(?6),?7,?7
 where (select count(*) from whiteboards where scope=?2 and channel_id is nullif(?3,'')
 and (scope='channel' or creator_id=?4))<100`, id, o.scope, o.cid, o.user.Id, b.Title, b.Data, o.now)
	if err != nil {
		return "", err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return "", problem{409, "화이트보드는 영역당 최대 100개까지 저장할 수 있습니다."}
	}
	return id, nil
}

func (o *teamOp) boardRequest(r *http.Request, p []string, body any) (any, error) {
	var id string
	if len(p) == 1 {
		switch r.Method {
		case "GET":
			q, err := teamFilters(r, "personal")
			if err != nil {
				return nil, err
			}
			return o.boards("", q.Get("scope"), q.Get("channel_id"))
		case "POST":
			created, err := o.createBoard(body.(*boardCreate))
			if err != nil {
				return nil, err
			}
			id = created
		default:
			return nil, missing
		}
	} else if len(p) == 2 {
		id = p[1]
		var creator string
		err := o.tx.QueryRow("select scope,coalesce(channel_id,''),creator_id from whiteboards where id=?", id).Scan(&o.scope, &o.cid, &creator)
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
			b := body.(*boardFields)
			if err = b.validate(); err != nil {
				return nil, err
			}
			if _, err = o.tx.Exec(`update whiteboards set title=coalesce(lt_enc(?),title),data_json=coalesce(lt_enc(?),data_json),
 updated_by=?,updated_at=? where id=?`, b.Title, b.Data, o.user.Id, o.now, id); err != nil {
				return nil, err
			}
		case "DELETE":
			if creator != o.user.Id && o.user.Role != "admin" {
				return nil, forbidden
			}
			_, err = o.tx.Exec("delete from whiteboards where id=?", id)
			return M{"ok": true}, err
		default:
			return nil, missing
		}
	} else {
		return nil, missing
	}
	rows, err := o.boards(id, "", "")
	if err != nil {
		return nil, err
	}
	if len(rows) != 1 {
		return nil, forbidden
	}
	return rows[0], nil
}
