package main

import (
	"database/sql"
	"localmessenger/trust"
)

// Keep the baseline and revocation in the same transaction, including on restore.
// Upgrades without a baseline keep their existing sessions.
func (a *app) bindCertificates(ep endpoints) error {
	value := trust.Fingerprint(ep.inside.Leaf)
	if ep.outside.Leaf != nil {
		value += "\n" + trust.Fingerprint(ep.outside.Leaf)
	}
	tx, err := a.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var old string
	err = tx.QueryRow("select value from app_meta where key='session_fingerprints'").Scan(&old)
	if err != nil && err != sql.ErrNoRows {
		return err
	}
	if old == value {
		return nil
	}
	if err == nil {
		if _, err = tx.Exec("delete from sessions"); err != nil {
			return err
		}
	}
	if _, err = tx.Exec("insert or replace into app_meta(key,value) values('session_fingerprints',?)", value); err != nil {
		return err
	}
	return tx.Commit()
}
