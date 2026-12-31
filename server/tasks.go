package main

import (
	"net/http"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
)

type taskFields struct {
	Title       *string `json:"title"`
	Description *string `json:"description"`
	Status      *string `json:"status"`
	Priority    *string `json:"priority"`
	Assignee    *string `json:"assignee_id"`
	Due         *string `json:"due_date"`
}
type taskCreate struct {
	taskFields
	Scope   string `json:"scope"`
	Channel string `json:"channel_id"`
	Source  string `json:"source_post_id"`
}
type taskPatch struct {
	taskFields
	Order *int64 `json:"sort_order"`
}

func (o *teamOp) validateTask(f *taskFields) error {
	if f.Title != nil {
		title, ok := teamTitle(*f.Title, 200)
		if !ok {
			return invalid
		}
		f.Title = &title
	}
	if f.Description != nil && utf8.RuneCountInString(*f.Description) > 4000 {
		return invalid
	}
	if f.Status != nil && *f.Status != "todo" && *f.Status != "doing" && *f.Status != "done" {
		return invalid
	}
	if f.Priority != nil && *f.Priority != "low" && *f.Priority != "normal" && *f.Priority != "high" {
		return invalid
	}
	if f.Due != nil && *f.Due != "" {
		date, err := time.Parse(time.DateOnly, *f.Due)
		if err != nil || date.Year() < 1970 || date.Year() > 2100 {
			return invalid
		}
	}
	if f.Assignee != nil && *f.Assignee != "" {
		if o.scope == "personal" {
			if *f.Assignee != o.user.Id {
				return invalid
			}
		} else {
			var active bool
			err := o.tx.QueryRow(`select exists(select 1 from channel_members m join users u on u.id=m.user_id
 where m.channel_id=? and m.user_id=? and u.is_active=1)`, o.cid, *f.Assignee).Scan(&active)
			if err != nil {
				return err
			}
			if !active {
				return invalid
			}
		}
	}
	return nil
}

// The source can be in another room. Only join the source row when the
// requesting user can still read the original thread in that room.
const readableSource = `p.delete_at=0 and p.post_type='' and exists(
 select 1 from channel_members sm join channels sc on sc.id=sm.channel_id
 left join posts root on root.id=p.root_id
 where sm.user_id=?1 and sm.channel_id=p.channel_id and (sc.type!='P' or coalesce(root.created_seq,p.created_seq)>=sm.joined_seq))`

func (o *teamOp) tasks(id, scope, cid string, mine bool, from, to string) ([]M, error) {
	return o.rows(`select t.id,t.scope,t.channel_id,coalesce(lt_dec(c.name),'') channel_name,
 p.id source_post_id,p.channel_id source_channel_id,p.root_id source_root_id,
 t.creator_id,u.display_name creator_name,t.assignee_id,a.display_name assignee_name,lt_dec(t.title) title,
 lt_dec(t.description) description,t.status,t.priority,t.due_date,t.sort_order,t.created_at,t.updated_at
 from tasks t join users u on u.id=t.creator_id left join users a on a.id=t.assignee_id
 left join channels c on c.id=t.channel_id left join channel_members m on m.channel_id=c.id and m.user_id=?1
 left join posts p on p.id=t.source_post_id and `+readableSource+`
 where ((t.scope='personal' and t.creator_id=?1) or (t.scope='channel' and m.user_id is not null))
 and (?2='' or t.id=?2) and (?3='' or t.scope=?3) and (?4='' or t.channel_id=?4)
 and (not ?5 or t.assignee_id=?1 or t.scope='personal')
 and (?6='' or t.due_date>=?6) and (?7='' or (t.due_date!='' and t.due_date<=?7))
 order by t.sort_order,t.updated_at desc,t.id`, o.user.Id, id, scope, cid, mine, from, to)
}

func (o *teamOp) listTasks(r *http.Request) (any, error) {
	q, err := teamFilters(r, "personal")
	if err != nil {
		return nil, err
	}
	for _, key := range []string{"from", "to"} {
		if q.Has(key) {
			if _, err = time.Parse(time.DateOnly, q.Get(key)); err != nil || len(q[key]) != 1 {
				return nil, invalid
			}
		}
	}
	from, to, mine := q.Get("from"), q.Get("to"), q.Get("mine")
	if to != "" && from > to || len(q["mine"]) > 1 || mine != "" && mine != "1" && mine != "0" {
		return nil, invalid
	}
	return o.tasks("", q.Get("scope"), q.Get("channel_id"), mine == "1", from, to)
}

func (o *teamOp) createTask(b *taskCreate) (string, error) {
	o.scope, o.cid = b.Scope, b.Channel
	if err := o.destination(o.scope, o.cid); err != nil {
		return "", err
	}
	if b.Title == nil {
		return "", invalid
	}
	if err := o.validateTask(&b.taskFields); err != nil {
		return "", err
	}
	if b.Source != "" {
		var ok bool
		err := o.tx.QueryRow("select exists(select 1 from posts p where p.id=?2 and "+readableSource+")", o.user.Id, b.Source).Scan(&ok)
		if err != nil {
			return "", err
		}
		if !ok {
			return "", forbidden
		}
	}
	id := uuid.NewString()
	res, err := o.tx.Exec(`insert into tasks(id,scope,channel_id,source_post_id,creator_id,assignee_id,title,description,status,priority,due_date,created_at,updated_at)
 select ?,?,nullif(?,''),nullif(?,''),?,nullif(?,''),lt_enc(?),lt_enc(coalesce(?,'')),coalesce(?,'todo'),coalesce(?,'normal'),coalesce(?,''),?,?
 where (select count(*) from tasks where scope=? and ((scope='personal' and creator_id=?) or channel_id=?))<500`,
		id, o.scope, o.cid, b.Source, o.user.Id, b.Assignee, b.Title, b.Description, b.Status, b.Priority, b.Due, o.now, o.now, o.scope, o.user.Id, o.cid)
	if err != nil {
		return "", err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return "", problem{409, "할 일은 영역당 최대 500개까지 등록할 수 있습니다."}
	}
	return id, nil
}

func (o *teamOp) taskRequest(r *http.Request, p []string, body any) (any, error) {
	o.kind = "task_change"
	var id, creator string
	var err error
	switch {
	case len(p) == 1 && r.Method == "GET":
		return o.listTasks(r)
	case len(p) == 1 && r.Method == "POST":
		id, err = o.createTask(body.(*taskCreate))
	case len(p) == 2 && (r.Method == "PATCH" || r.Method == "DELETE"):
		id = p[1]
		err = o.tx.QueryRow("select scope,coalesce(channel_id,''),creator_id from tasks where id=?", id).Scan(&o.scope, &o.cid, &creator)
		if err != nil {
			return nil, err
		}
		if o.scope == "personal" && creator != o.user.Id {
			return nil, forbidden
		}
		if err = o.destination(o.scope, o.cid); err != nil {
			return nil, err
		}
		if r.Method == "DELETE" {
			if creator != o.user.Id && o.user.Role != "admin" {
				return nil, forbidden
			}
			_, err = o.tx.Exec("delete from tasks where id=?", id)
			return M{"ok": true}, err
		}
		b := body.(*taskPatch)
		if b.taskFields == (taskFields{}) && b.Order == nil {
			return nil, invalid
		}
		if err = o.validateTask(&b.taskFields); err != nil {
			return nil, err
		}
		_, err = o.tx.Exec(`update tasks set title=coalesce(lt_enc(?),title),description=coalesce(lt_enc(?),description),
 status=coalesce(?,status),priority=coalesce(?,priority),assignee_id=nullif(coalesce(?,assignee_id),''),
 due_date=coalesce(?,due_date),sort_order=coalesce(?,sort_order),updated_at=? where id=?`,
			b.Title, b.Description, b.Status, b.Priority, b.Assignee, b.Due, b.Order, o.now, id)
	default:
		return nil, missing
	}
	if err != nil {
		return nil, err
	}
	rows, err := o.tasks(id, "", "", false, "", "")
	if err != nil {
		return nil, err
	}
	if len(rows) != 1 {
		return nil, missing
	}
	return rows[0], nil
}
