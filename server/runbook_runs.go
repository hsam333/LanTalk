package main

import (
	"encoding/json"
	"fmt"
	"net/url"

	"github.com/google/uuid"
)

var runbookLabels = map[string]string{
	"in_progress": "진행 중", "aborted": "중단", "completed": "완료",
	"pending": "대기", "done": "완료", "skipped": "건너뜀",
}

func validRunStatus(s string) bool { return s == "in_progress" || s == "aborted" || s == "completed" }

// Snapshot the template within the same immediate transaction as the quota
// check. Each step gets its own UUID and fresh ciphertext.
func (o *teamOp) startRun(b *runCreate) error {
	if !validTeamID(b.TemplateID) {
		return invalid
	}
	if _, _, err := o.runbookAccess(true, b.TemplateID); err != nil {
		return err
	}
	if err := validateRunbookText(b.Title, b.Summary); err != nil {
		return err
	}
	var title, category, raw string
	err := o.tx.QueryRow("select lt_dec(title),lt_dec(category),lt_dec(steps_json) from runbook_templates where id=?", b.TemplateID).Scan(&title, &category, &raw)
	if err != nil {
		return err
	}
	if b.Title != nil {
		title = *b.Title
	}
	var steps []runbookStepSpec
	if err = json.Unmarshal([]byte(raw), &steps); err != nil {
		return err
	}
	if len(steps) == 0 || len(steps) > 50 {
		return invalid
	}
	o.runbookID = uuid.NewString()
	res, err := o.tx.Exec(`insert into runbook_runs(id,template_id,scope,channel_id,creator_id,updated_by,title,category,summary_note,started_at,updated_at)
 select ?1,?2,?3,nullif(?4,''),?5,?5,lt_enc(?6),lt_enc(?7),lt_enc(coalesce(?8,'')),?9,?9
 where (select count(*) from runbook_runs where scope=?3 and channel_id is nullif(?4,'') and (scope='channel' or creator_id=?5))<300`,
		o.runbookID, b.TemplateID, o.scope, o.cid, o.user.Id, title, category, b.Summary, o.now)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return problem{409, "절차서는 영역당 최대 300회까지 등록할 수 있습니다."}
	}
	for i, s := range steps {
		_, err = o.tx.Exec(`insert into runbook_run_steps(id,run_id,step_order,title,guide,require_evidence,require_signoff,updated_at)
 values(?,?,?,lt_enc(?),lt_enc(?),?,?,?)`, uuid.NewString(), o.runbookID, i, s.Title, s.Guide, s.Evidence, s.Signoff, o.now)
		if err != nil {
			return err
		}
	}
	return nil
}

const pendingSignoff = "require_signoff=1 and status='done' and signoff_by is null"

func (o *teamOp) runs(q url.Values) ([]M, error) {
	status, pending := q.Get("status"), q.Get("pending_signoff")
	if len(q["status"]) > 1 || len(q["pending_signoff"]) > 1 || status != "" && !validRunStatus(status) || q.Has("pending_signoff") && pending != "1" && pending != "0" {
		return nil, invalid
	}
	return o.rows("select "+runbookColumns+`,b.template_id,b.status,lt_dec(b.summary_note) summary_note,b.started_at,b.completed_at,
 (select count(*) from runbook_run_steps where run_id=b.id) total_steps,
 (select count(*) from runbook_run_steps where run_id=b.id and status='done') done_steps,
 (select count(*) from runbook_run_steps where run_id=b.id and status='skipped') skipped_steps,
 (select count(*) from runbook_run_steps where run_id=b.id and `+pendingSignoff+`) pending_signoff_count,
 (select count(*) from runbook_run_steps where run_id=b.id and status='pending' and (assignee_id=?1 or b.scope='personal')) my_pending_steps
 from runbook_runs b`+runbookVisibility+` and (?5='' or b.status=?5) and (?6=0 or pending_signoff_count>0)
 order by b.updated_at desc,b.id`, o.user.Id, o.runbookID, q.Get("scope"), q.Get("channel_id"), status, pending == "1")
}

func (o *teamOp) runDetail() (M, error) {
	rows, err := o.runs(nil)
	if err != nil {
		return nil, err
	}
	if len(rows) != 1 {
		return nil, missing
	}
	rows[0]["steps"], err = o.runSteps("")
	return rows[0], err
}

func (o *teamOp) patchRun(b *runPatch) error {
	if *b == (runPatch{}) || b.Status != nil && !validRunStatus(*b.Status) {
		return invalid
	}
	if err := validateRunbookText(b.Title, b.Summary); err != nil {
		return err
	}
	if b.Status != nil && *b.Status == "completed" {
		var blocked bool
		if err := o.tx.QueryRow("select exists(select 1 from runbook_run_steps where run_id=? and (status='pending' or ("+pendingSignoff+")))", o.runbookID).Scan(&blocked); err != nil {
			return err
		}
		if blocked {
			return problem{409, "미완료 단계 또는 승인 대기 단계가 남아 있습니다."}
		}
	}
	_, err := o.tx.Exec(`update runbook_runs set title=coalesce(lt_enc(?1),title),summary_note=coalesce(lt_enc(?2),summary_note),
 status=coalesce(?3,status),completed_at=case when ?3 is null or ?3=status then completed_at when ?3='completed' then ?4 else 0 end,
 updated_by=?5,updated_at=?4 where id=?6`, b.Title, b.Summary, b.Status, o.now, o.user.Id, o.runbookID)
	return err
}

func (o *teamOp) shareRun(b *summaryShare) (M, error) {
	var title, status string
	var done, total, approved, required int
	err := o.tx.QueryRow(`select lt_dec(b.title),b.status,sum(s.status='done'),count(*),count(s.signoff_by),sum(s.require_signoff)
 from runbook_runs b join runbook_run_steps s on s.run_id=b.id where b.id=? group by b.id`, o.runbookID).Scan(&title, &status, &done, &total, &approved, &required)
	if err != nil {
		return nil, err
	}
	return o.shareSummary(b, fmt.Sprintf("[업무 절차서] %s\n%s · 완료 %d/%d단계 · 승인 %d/%d건", title, runbookLabels[status], done, total, approved, required))
}
