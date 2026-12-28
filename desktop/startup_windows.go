//go:build production && !smoketest

package main

import (
	"errors"
	"golang.org/x/sys/windows/registry"
	"os"
)

func startup(enabled bool) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	k, _, err := registry.CreateKey(registry.CURRENT_USER, `Software\Microsoft\Windows\CurrentVersion\Run`, registry.SET_VALUE)
	if err != nil {
		return err
	}
	defer k.Close()
	if enabled {
		return k.SetStringValue("LanTalk", `"`+exe+`"`)
	}
	err = k.DeleteValue("LanTalk")
	if errors.Is(err, registry.ErrNotExist) {
		return nil
	}
	return err
}
