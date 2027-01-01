package main

import "unicode/utf8"

type stepPatch struct {
	Assignee *string  `json:"assignee_id"`
	Status   *string  `json:"status"`
	Note     *string  `json:"result_note"`
	Add      []string `json:"add_file_ids"`
	Remove   []string `json:"remove_file_ids"`
}
type stepApproval struct {
	Approve *bool `json:"approve"`
}

func (o *teamOp) runSteps(id string) ([]M, error) {
	steps, err := o.rows(`select s.id,s.run_id,s.step_order,lt_dec(s.title) title,lt_dec(s.guide) guide,s.require_evidence,s.require_signoff,
 s.assignee_id,u.display_name assignee_name,s.status,lt_dec(s.result_note) result_note,s.done_by,d.display_name done_by_name,s.done_at,
 s.signoff_by,v.display_name signoff_by_name,s.signoff_at,s.updated_at
 from runbook_run_steps s left join users u on u.id=s.assignee_id left join users d on d.id=s.done_by left join users v on v.id=s.signoff_by
 where s.run_id=?1 and (?2='' or s.id=?2) order by s.step_order`, o.runbookID, id)
	if err != nil {
		return nil, err
	}
	byID := map[string]M{}
	for _, s := range steps {
		s["require_evidence"] = s["require_evidence"] == int64(1)
		s["require_signoff"] = s["require_signoff"] == int64(1)
		s["files"] = []M{}
		byID[s["id"].(string)] = s
	}
	files, err := o.rows(`select f.runbook_step_id,f.id,lt_dec(f.original_name_nfc) name,f.size_bytes size,f.mime_type mime,f.preview_path!='' has_thumb
 from runbook_run_steps s join file_infos f on f.runbook_step_id=s.id
 where s.run_id=?1 and (?2='' or s.id=?2) and f.delete_at=0 order by f.created_at,f.id`, o.runbookID, id)
	if err != nil {
		return nil, err
	}
	for _, f := range files {
		s := byID[f["runbook_step_id"].(string)]
		delete(f, "runbook_step_id")
		f["has_thumb"] = f["has_thumb"] == int64(1)
		s["files"] = append(s["files"].([]M), f)
	}
	return steps, nil
}

// Remove metadata before the foreign keys cascade. The caller erases files
// only after commit, including when the channel keeps its chat archive.
func (o *operation) eraseRunbookFiles(runID, cid string) error {
	rows, err := o.rows(`delete from file_infos where runbook_step_id in
 (select s.id from runbook_run_steps s join runbook_runs b on b.id=s.run_id where b.id=? or b.channel_id=?) returning id`, runID, cid)
	if err != nil {
		return err
	}
	for _, f := range rows {
		o.eraseIDs = append(o.eraseIDs, f["id"].(string))
	}
	return nil
}

func (o *teamOp) evidence(id string, b *stepPatch, required bool) error {
	if len(b.Add) > 10 || len(b.Remove) > 10 {
		return invalid
	}
	for _, fid := range b.Remove {
		if !validTeamID(fid) {
			return invalid
		}
		var erased string
		if err := o.tx.QueryRow("delete from file_infos where id=? and runbook_step_id=? returning id", fid, id).Scan(&erased); err != nil {
			return err
		}
		o.eraseIDs = append(o.eraseIDs, erased)
	}
	for _, fid := range b.Add {
		if !validTeamID(fid) {
			return invalid
		}
		res, err := o.tx.Exec(`update file_infos set runbook_step_id=?,pending_scope='' where id=? and uploader_id=? and pending_scope='runbook'
 and channel_id is null and post_id is null and schedule_id is null and wiki_id is null and memo_id is null
 and runbook_step_id is null and delete_at=0 and is_preserved=0`, id, fid, o.user.Id)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n != 1 {
			return forbidden
		}
	}
	var n int
	if err := o.tx.QueryRow("select count(*) from file_infos where runbook_step_id=? and delete_at=0", id).Scan(&n); err != nil {
		return err
	}
	if n > 10 {
		return problem{409, "증빙은 단계당 최대 10개까지 첨부할 수 있습니다."}
	}
	if n == 0 && required {
		return problem{409, "증빙 파일 또는 스크린샷 첨부가 필요한 단계입니다."}
	}
	return nil
}

func (o *teamOp) patchStep(id, status string, required bool, b *stepPatch) error {
	if b.Assignee == nil && b.Status == nil && b.Note == nil && len(b.Add)+len(b.Remove) == 0 {
		return invalid
	}
	if b.Note != nil && utf8.RuneCountInString(*b.Note) > 4000 {
		return invalid
	}
	if err := o.validateTask(&taskFields{Assignee: b.Assignee}); err != nil {
		return err
	}
	if b.Status != nil {
		status = *b.Status
	}
	if status != "pending" && status != "done" && status != "skipped" {
		return invalid
	}
	if err := o.evidence(id, b, required && status == "done"); err != nil {
		return err
	}
	// An approval applies to the evidence and result that were reviewed.
	_, err := o.tx.Exec(`update runbook_run_steps set assignee_id=nullif(coalesce(?1,assignee_id),''),
 result_note=coalesce(lt_enc(?2),result_note),status=?3,
 done_by=case when ?3!='done' then null when status='done' then done_by else ?4 end,
 done_at=case when ?3!='done' then 0 when status='done' then done_at else ?5 end,
 signoff_by=case when ?3='done' and not ?6 and (?2 is null or ?2=lt_dec(result_note)) then signoff_by end,
 signoff_at=case when ?3='done' and not ?6 and (?2 is null or ?2=lt_dec(result_note)) then signoff_at else 0 end,
 updated_at=?5 where id=?7 and run_id=?8`, b.Assignee, b.Note, status, o.user.Id, o.now, len(b.Add)+len(b.Remove) > 0, id, o.runbookID)
	return err
}

func (o *teamOp) updateRunStep(runStatus, id string, body any) (M, error) {
	if runStatus != "in_progress" {
		return nil, problem{409, "진행 중인 절차서만 수정할 수 있습니다."}
	}
	var status string
	var evidence, signoff bool
	err := o.tx.QueryRow("select status,require_evidence,require_signoff from runbook_run_steps where id=? and run_id=?", id, o.runbookID).Scan(&status, &evidence, &signoff)
	if err != nil {
		return nil, err
	}
	switch b := body.(type) {
	case *stepPatch:
		err = o.patchStep(id, status, evidence, b)
	case *stepApproval:
		if b.Approve == nil {
			return nil, invalid
		}
		if !signoff || status != "done" {
			return nil, problem{409, "승인이 필요한 완료 단계만 승인할 수 있습니다."}
		}
		_, err = o.tx.Exec(`update runbook_run_steps set signoff_by=case when ?1 then ?2 end,
 signoff_at=case when ?1 then ?3 else 0 end,updated_at=?3 where id=?4 and run_id=?5`, *b.Approve, o.user.Id, o.now, id, o.runbookID)
	default:
		return nil, missing
	}
	if err != nil {
		return nil, err
	}
	if _, err = o.tx.Exec("update runbook_runs set updated_by=?,updated_at=? where id=?", o.user.Id, o.now, o.runbookID); err != nil {
		return nil, err
	}
	steps, err := o.runSteps(id)
	if err != nil {
		return nil, err
	}
	if len(steps) != 1 {
		return nil, missing
	}
	return steps[0], nil
}
