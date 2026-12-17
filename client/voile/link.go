package main

import (
	"log"
	"net/url"
	"slices"
	"strings"

	"github.com/egoist/mygo"
)

func linkScheme() string { return strings.ToLower(appName()) }

// itemLink は項目のリンク（voile://open?library=<ID>&item=<ID>）。
type itemLink struct{ lib, item string }

func parseLink(raw string) (itemLink, bool) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != linkScheme() || u.Host != "open" {
		return itemLink{}, false
	}
	q := u.Query()
	ln := itemLink{lib: q.Get("library"), item: q.Get("item")}
	return ln, ln.lib != "" && ln.item != ""
}

// listenLinks は App.Run より前に呼ぶ。リンクを開くたびに別の Voile が起動し、引数を先に動いていた Voile に渡して終わる。
func (a *App) listenLinks() {
	if err := mygo.App.RegisterURLScheme(linkScheme()); err != nil {
		log.Printf("リンクの登録に失敗しました：%v", err)
	}
	mygo.App.OnSecondInstance(func(args []string, _ string) {
		if asksQuit(args) {
			mygo.App.Quit()
			return
		}
		if mainWindow == nil {
			return
		}
		if mainWindow.IsMinimized() {
			mainWindow.Restore()
		}
		mainWindow.Show()
	})
	mygo.App.OnOpenURL(func(raw string) {
		if ln, ok := parseLink(raw); ok {
			a.openLink(ln)
		}
	})
}

// openLink は主スレッドから呼ぶ。コアにつながっていないか、ライブラリを読み込んでいるかロック中なら、済んでから開く。
func (a *App) openLink(ln itemLink) {
	a.link = ln
	if a.phase.Peek() != PhaseReady {
		return
	}
	if a.lib(ln.lib) == nil {
		a.link = itemLink{}
		a.ctx.Toast("リンク先のライブラリが見つかりません")
		return
	}
	if a.where.Peek().Lib != ln.lib {
		a.choose(Where{Lib: ln.lib, Kind: PlaceAll})
		a.link = ln
	}
	a.followLink()
}

// followLink は待っているリンクの項目をビューアで開く。見ている一覧にない項目なら「すべて」に移る。フォルダを格納していれば、項目の入っているフォルダに移る。
func (a *App) followLink() {
	ln := a.link
	l := a.lib(ln.lib)
	if l == nil || a.where.Peek().Lib != ln.lib || l.loading || !l.Loaded.Peek() {
		return
	}
	a.link = itemLink{}
	it := l.items[ln.item]
	if it == nil {
		a.ctx.Toast("リンク先の項目が見つかりません")
		return
	}
	if !slices.ContainsFunc(a.order.Peek(), func(it *Item) bool { return it.ID == ln.item && !it.Trashed }) {
		a.query.Set("")
		a.clearFilter()
		to := Where{Lib: ln.lib, Kind: PlaceAll}
		if f := it.Data.Peek().Folder; f != "" && !a.flat.Peek() {
			to.Kind, to.ID = PlaceFolder, f
		}
		a.choose(to)
	}
	a.openViewer(ln.item)
}
