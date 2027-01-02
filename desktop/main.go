package main

import (
	"context"
	"fmt"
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

// defaultAppOptions describes the native window before the frontend applies its theme.
func defaultAppOptions(client *Client, title, dir, runtimeDir string) *options.App {
	opts := &options.App{
		DragAndDrop:      &options.DragAndDrop{EnableFileDrop: true},
		Title:            title,
		Width:            1050,
		Height:           770,
		MinWidth:         430,
		MinHeight:        620,
		BackgroundColour: &options.RGBA{R: 247, G: 247, B: 248, A: 255},
		AssetServer:      &assetserver.Options{Assets: assets.Files()},
		Bind:             []interface{}{client},
		Windows:          &windows.Options{WebviewUserDataPath: filepath.Join(dir, "LocalMessenger", "WebView"), WebviewBrowserPath: runtimeDir},
	}
	switch client.popout {
	case wikiPopout:
		opts.Title = "공용 위키 · 랜톡"
		opts.Width, opts.Height = 1140, 760
		opts.MinWidth, opts.MinHeight = 760, 560
	case calendarPopout:
		opts.Title = "팀 일정 · 랜톡"
		opts.Width, opts.Height = 980, 680
		opts.MinWidth, opts.MinHeight = 620, 520
	case toolboxPopout:
		opts.Title = "미니 툴박스 · 랜톡"
		opts.Width, opts.Height = 880, 680
		opts.MinWidth, opts.MinHeight = 620, 520
	case whiteboardPopout:
		opts.Title = "화이트보드 · 랜톡"
		opts.Width, opts.Height = 1140, 760
		opts.MinWidth, opts.MinHeight = 760, 560
	case workhubPopout:
		opts.Title = "업무 허브 · 랜톡"
		opts.Width, opts.Height = 1100, 740
		opts.MinWidth, opts.MinHeight = 720, 540
	case diagramPopout:
		opts.Title = "다이어그램 · 랜톡"
		opts.Width, opts.Height = 1200, 780
		opts.MinWidth, opts.MinHeight = 780, 580
	case reconcilePopout:
		opts.Title = "CSV 대사기 · 랜톡"
		opts.Width, opts.Height = 1180, 760
		opts.MinWidth, opts.MinHeight = 760, 560
	case "":
		// Main window uses the defaults above.
	default:
		opts.Width, opts.Height = 460, 680
	}
	return opts
}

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
			if target != "" {
				fmt.Fprintln(os.Stdout, "err:"+popoutFailed)
				return
			}
			panic(err)
		}
		if lock == nil {
			if target != "" {
				fmt.Fprintln(os.Stdout, "restored")
			}
			return
		}
		defer lock.close()
	}
	if target != "" {
		name, err := client.receiveWindow(target, os.Stdin)
		if err != nil {
			fmt.Fprintln(os.Stdout, "err:"+safePopoutError(err))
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
	opts := defaultAppOptions(client, title, dir, runtimeDir)
	opts.OnStartup = func(ctx context.Context) {
		client.ctx = ctx
		runtime.OnFileDrop(ctx, client.drop)
		if client.popout == "" {
			go client.tray.run(ctx, client.requestQuit)
		}
	}
	opts.OnShutdown = func(context.Context) {
		client.tray.post(trayStop)
		client.cancelAndWaitTransfers(quitTransferTimeout)
		client.Disconnect()
	}
	if lock != nil {
		opts.Windows.WindowClassName = instanceID
		opts.OnDomReady = func(ctx context.Context) {
			lock.listen(func() { restoreInstance(ctx, instanceID) })
		}
	}
	if client.popout == "" {
		opts.OnBeforeClose = client.beforeClose
	}
	if testOptions != nil {
		testOptions(opts)
	}
	if target != "" {
		fmt.Fprintln(os.Stdout, "ok")
	}
	err := wails.Run(opts)
	if err != nil {
		panic(err)
	}
}
