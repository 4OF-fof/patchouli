package main

import (
	"log"
	"os"

	"github.com/egoist/mygo"
	_ "github.com/egoist/mygo/locales/ja"
	"github.com/egoist/mygo/ui"
)

var mainWindow *mygo.Window

func main() {
	mygo.App.SetName(appName())
	if code, ok := installStep(os.Args[1:]); ok {
		os.Exit(code)
	}
	if !mygo.App.RequestSingleInstanceLock() {
		return
	}
	a := newApp()
	a.listenLinks()
	if err := servePlayer(); err != nil {
		log.Printf("YouTube のプレーヤーの準備に失敗しました：%v", err)
	}
	mygo.App.WhenReady(func() {
		mainWindow = mygo.NewWindow(mygo.WindowOptions{
			Title:          "Voile",
			Width:          1280,
			Height:         820,
			MinWidth:       880,
			MinHeight:      560,
			StateKey:       "main",
			TitleBarStyle:  mygo.TitleBarHidden,
			TitleBarHeight: hToolbar,
			Content:        ui.View(a.view),
		})
		mainWindow.OnClose(func(*mygo.CloseEvent) { a.flushNotes() })
		mainWindow.OnClosed(a.closeWindows)
		followFull(mainWindow, a.main.viewHost)
		// 全画面のまま終えると次も全画面で開くが、一覧には全画面を終える操作がない
		mainWindow.SetFullScreen(false)
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}
