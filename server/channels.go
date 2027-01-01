package main

import (
	"crypto/rand"
	"strings"
	"time"
)

// Membership and its system post use a single event and visibility boundary.
func (o *operation) membership(cid, uid, suffix string) error {
	var name string
	if err := o.tx.QueryRow("select display_name from users where id=?", uid).Scan(&name); err != nil {
		return err
	}
	id := rand.Text()
	seq, err := o.event(cid, "channel_member_updated", id)
	if err != nil {
		return err
	}
	_, err = o.tx.Exec(`insert into posts(id,channel_id,created_seq,user_id,client_request_id,request_hash,message,search_text_nfc,post_type,created_at)
 values(?,?,?,?,?,'',lt_enc(?),'','system',?)`, id, cid, seq, uid, "sys:"+rand.Text(), name+" 님이 "+suffix, time.Now().UnixMilli())
	return err
}

func (ch conversation) manage(method string) (any, error) {
	i := ch.input
	if method == "PATCH" {
		name := strings.TrimSpace(i.Name)
		if name == "" || len([]rune(name)) > 64 || len(i.Description) > 1024 {
			return nil, invalid
		}
		if _, e := ch.tx.Exec("update channels set name=lt_enc(?),description=lt_enc(?) where id=?", name, i.Description, ch.id); e != nil {
			return nil, e
		}
		_, e := ch.event(ch.id, "channel_updated", "")
		return M{"ok": true}, e
	}
	if i.DeleteFiles == nil {
		return nil, invalid
	}
	var name, kind string
	if e := ch.tx.QueryRow("select lt_dec(name),type from channels where id=?", ch.id).Scan(&name, &kind); e != nil {
		return nil, e
	}
	members, e := ch.rows("select user_id from channel_members where channel_id=?", ch.id)
	if e != nil {
		return nil, e
	}
	ch.removed = map[string]bool{}
	for _, m := range members {
		ch.removed[m["user_id"].(string)] = true
	}
	if _, e = ch.tx.Exec("delete from file_infos where channel_id=? and delete_at>0", ch.id); e != nil {
		return nil, e
	}
	// Evidence belongs to its run, never to the preserved chat archive.
	if e = ch.eraseRunbookFiles("", ch.id); e != nil {
		return nil, e
	}
	if *i.DeleteFiles {
		// File paths are derived from UUIDs by erase, never from user filenames.
		files, e := ch.rows("delete from file_infos where channel_id=? returning id", ch.id)
		if e != nil {
			return nil, e
		}
		for _, f := range files {
			ch.eraseIDs = append(ch.eraseIDs, f["id"].(string))
		}
	} else {
		_, e = ch.tx.Exec("update file_infos set channel_id=null,post_id=null,schedule_id=null,is_preserved=1,archived_origin_name=lt_enc(?),archived_origin_type=? where channel_id=?", name, kind, ch.id)
		if e != nil {
			return nil, e
		}
	}
	for _, q := range []string{"delete from posts where channel_id=? and root_id is not null", "delete from posts where channel_id=?", "delete from channels where id=?"} {
		if _, e = ch.tx.Exec(q, ch.id); e != nil {
			return nil, e
		}
	}
	return M{"ok": true}, nil
}
