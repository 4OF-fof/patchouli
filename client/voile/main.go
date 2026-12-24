package main

import (
	"log"
	"os"

	"github.com/egoist/mygo"
	_ "github.com/egoist/mygo/locales/ja"
	"github.com/egoist/mygo/ui"

	"github.com/4OF-fof/patchouli/sdk/kit"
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
	place := loadPlace()
	mygo.App.SetWindowStateStore(place)
	mygo.App.WhenReady(func() {
		mainWindow = kit.NewWindow(place.options(mygo.WindowOptions{
			Title:          "Voile",
			Width:          1280,
			Height:         820,
			MinWidth:       880,
			MinHeight:      560,
			TitleBarHeight: hToolbar,
			Content:        ui.View(a.view),
		}))
		place.follow(mainWindow)
		mainWindow.OnClose(func(*mygo.CloseEvent) { a.flushNotes() })
		mainWindow.OnClosed(a.closeWindows)
		followFull(mainWindow, a.main.viewHost)
	})
	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}
