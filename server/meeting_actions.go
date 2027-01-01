package main

import "github.com/google/uuid"

type actionFields struct {
	Title    *string `json:"title"`
	Assignee *string `json:"assignee_id"`
	Due      *string `json:"due_date"`
	Priority *string `json:"priority"`
}
type actionPatch struct {
	actionFields
	Order *int64 `json:"sort_order"`
}

func (o *teamOp) validateAction(b *actionFields) error {
	f := taskFields{Title: b.Title, Assignee: b.Assignee, Due: b.Due, Priority: b.Priority}
	if err := o.validateTask(&f); err != nil {
		return err
	}
	b.Title = f.Title
	return nil
}

func (o *teamOp) meetingActions(id string) ([]M, error) {
	return o.rows(`select a.id,a.meeting_id,lt_dec(a.title) title,a.assignee_id,u.display_name assignee_name,
 a.due_date,a.priority,a.task_id,t.status task_status,lt_dec(t.title) task_title,a.sort_order,a.created_at,a.updated_at
 from meeting_actions a left join users u on u.id=a.assignee_id left join tasks t on t.id=a.task_id
 where a.meeting_id=?1 and (?2='' or a.id=?2) order by a.sort_order,a.created_at,a.id`, o.meetingID, id)
}
func (o *teamOp) meetingAction(id string) (M, error) {
	rows, err := o.meetingActions(id)
	if err != nil {
		return nil, err
	}
	if len(rows) != 1 {
		return nil, missing
	}
	return rows[0], nil
}

func (o *teamOp) actionRequest(method string, p []string, body any) (any, error) {
	var id string
	if len(p) >= 4 {
		id = p[3]
		if !validTeamID(id) {
			return nil, missing
		}
	}
	switch {
	case len(p) == 3 && method == "POST":
		b := body.(*actionFields)
		if b.Title == nil {
			return nil, invalid
		}
		if err := o.validateAction(b); err != nil {
			return nil, err
		}
		id = uuid.NewString()
		res, err := o.tx.Exec(`insert into meeting_actions(id,meeting_id,title,assignee_id,due_date,priority,created_at,updated_at)
 select ?,?,lt_enc(?),nullif(?,''),coalesce(?,''),coalesce(?,'normal'),?,?
 where (select count(*) from meeting_actions where meeting_id=?)<100`, id, o.meetingID, b.Title, b.Assignee, b.Due, b.Priority, o.now, o.now, o.meetingID)
		if err != nil {
			return nil, err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return nil, problem{409, "후속 업무는 회의당 최대 100개까지 등록할 수 있습니다."}
		}
	case len(p) == 4 && method == "PATCH":
		b := body.(*actionPatch)
		if *b == (actionPatch{}) {
			return nil, invalid
		}
		if err := o.validateAction(&b.actionFields); err != nil {
			return nil, err
		}
		_, err := o.tx.Exec(`update meeting_actions set title=coalesce(lt_enc(?),title),assignee_id=nullif(coalesce(?,assignee_id),''),
 due_date=coalesce(?,due_date),priority=coalesce(?,priority),sort_order=coalesce(?,sort_order),updated_at=? where meeting_id=? and id=?`,
			b.Title, b.Assignee, b.Due, b.Priority, b.Order, o.now, o.meetingID, id)
		if err != nil {
			return nil, err
		}
	case len(p) == 4 && method == "DELETE":
		res, err := o.tx.Exec("delete from meeting_actions where meeting_id=? and id=?", o.meetingID, id)
		if err != nil {
			return nil, err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return nil, missing
		}
	case len(p) == 5 && method == "POST" && p[4] == "push-task":
		return o.pushMeetingTask(id)
	default:
		return nil, missing
	}
	if err := o.touchMeeting(); err != nil {
		return nil, err
	}
	if method == "DELETE" {
		return M{"ok": true}, nil
	}
	return o.meetingAction(id)
}

func (o *teamOp) touchMeeting() error {
	_, err := o.tx.Exec("update meetings set updated_by=?,updated_at=? where id=?", o.user.Id, o.now, o.meetingID)
	return err
}

// teamAPI holds an immediate transaction from the authorization check through
// commit. Deleting the linked task resets task_id via ON DELETE SET NULL.
func (o *teamOp) pushMeetingTask(id string) (M, error) {
	action, err := o.meetingAction(id)
	if err != nil {
		return nil, err
	}
	tid, linked := action["task_id"].(string)
	if linked {
		o.kind = "" // A retry is read-only, including WebSocket notifications.
	} else {
		var description string
		if err = o.tx.QueryRow("select '회의: '||lt_dec(title) from meetings where id=?", o.meetingID).Scan(&description); err != nil {
			return nil, err
		}
		title, priority, due := action["title"].(string), action["priority"].(string), action["due_date"].(string)
		assignee, _ := action["assignee_id"].(string)
		tid, err = o.createTask(&taskCreate{Scope: o.scope, Channel: o.cid, taskFields: taskFields{
			Title: &title, Description: &description, Priority: &priority, Due: &due, Assignee: &assignee,
		}})
		if err != nil {
			return nil, err
		}
		res, err := o.tx.Exec("update meeting_actions set task_id=?,updated_at=? where meeting_id=? and id=? and task_id is null", tid, o.now, o.meetingID, id)
		if err != nil {
			return nil, err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return nil, missing
		}
		if err = o.touchMeeting(); err != nil {
			return nil, err
		}
		action, err = o.meetingAction(id)
		if err != nil {
			return nil, err
		}
		o.taskCreated = true
	}
	tasks, err := o.tasks(tid, o.scope, o.cid, false, "", "")
	if err != nil {
		return nil, err
	}
	if len(tasks) != 1 {
		return nil, missing
	}
	return M{"created": !linked, "task": tasks[0], "action": action}, nil
}
