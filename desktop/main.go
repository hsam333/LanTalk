package main

import (
	"context"
	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/options/windows"
	"github.com/wailsapp/wails/v2/pkg/runtime"
	"localmessenger/assets"
	"os"
	"path/filepath"
)

var testOptions func(*options.App)

func main() {
	dir := os.Getenv("LOCALAPPDATA")
	if dir == "" {
		panic("사용자 설정 경로가 없습니다")
	}
	client := &Client{dir: filepath.Join(dir, "LocalMessenger", "pins")}
	title := "랜톡"
	args := os.Args[1:]
	if handoff, isUpdate, ok := parseUpdateArgs(args); isUpdate {
		if !ok {
			return
		}
		if testOptions == nil {
			if exe, e := os.Executable(); e == nil {
				handleUpdateHandoff(handoff, exe)
			}
		}
		client.updatedFrom = handoff.oldVersion
		args = nil
	}
	target, valid := windowTarget(args)
	if !valid {
		return
	}
	instanceID := instanceName(target)
	var lock *instanceLock
	if instanceID != "" {
		var err error
		lock, err = claimInstance(instanceID)
		if err != nil {
			panic(err)
		}
		if lock == nil {
			return
		}
		defer lock.close()
	}
	if target != "" {
		name, err := client.receiveWindow(target, os.Stdin)
		if err != nil {
			return
		}
		title = name + " · 랜톡"
	} else {
		client.initPrefs(startup)
	}
	exe, _ := os.Executable()
	runtimeDir := filepath.Join(filepath.Dir(exe), "WebView2")
	if _, e := os.Stat(filepath.Join(runtimeDir, "msedgewebview2.exe")); e != nil {
		runtimeDir = ""
	}
	opts := &options.App{DragAndDrop: &options.DragAndDrop{EnableFileDrop: true}, Title: title, Width: 1050, Height: 770, MinWidth: 430, MinHeight: 620, AssetServer: &assetserver.Options{Assets: assets.Files()}, Bind: []interface{}{client}, Windows: &windows.Options{WebviewUserDataPath: filepath.Join(dir, "LocalMessenger", "WebView"), WebviewBrowserPath: runtimeDir}, OnStartup: func(ctx context.Context) {
		client.ctx = ctx
		runtime.OnFileDrop(ctx, client.drop)
		if client.popout == "" {
			go client.tray.run(ctx, client.quit)
		}
	}, OnShutdown: func(context.Context) { client.tray.post(trayStop); client.Disconnect() }}
	if lock != nil {
		opts.Windows.WindowClassName = instanceID
		opts.OnDomReady = func(ctx context.Context) {
			lock.listen(func() { restoreInstance(ctx, instanceID) })
		}
	}
	if client.popout == wikiPopout {
		opts.Title = "공용 위키 · 랜톡"
		opts.Width, opts.Height = 1140, 760
		opts.MinWidth, opts.MinHeight = 760, 560
	} else if client.popout == calendarPopout {
		opts.Title = "팀 일정 · 랜톡"
		opts.Width, opts.Height = 980, 680
		opts.MinWidth, opts.MinHeight = 620, 520
	} else if client.popout != "" {
		opts.Width, opts.Height = 460, 680
	} else {
		opts.OnBeforeClose = client.beforeClose
	}
	if testOptions != nil {
		testOptions(opts)
	}
	err := wails.Run(opts)
	if err != nil {
		panic(err)
	}
}
