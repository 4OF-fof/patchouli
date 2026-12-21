package main

import (
	"maps"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"

	"github.com/egoist/mygo"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// Browser はライブラリのページの開き方。Outside なら内蔵ブラウザを使わない。Path は外部で開くブラウザの実行ファイルで、空なら OS の既定。
type Browser struct {
	Outside bool   `json:"outside,omitempty"`
	Path    string `json:"path,omitempty"`
}

// browserApp は OS に登録されているブラウザ。
type browserApp struct {
	name, path string
}

// otherBrowser は外部ブラウザの選択肢のうち、実行ファイルを選ぶもの。
const otherBrowser = "?other"

func (a *App) browserOf(lib string) Browser { return a.browsers.Get()[lib] }

func (a *App) setBrowser(lib string, edit func(b *Browser)) {
	all := maps.Clone(a.browsers.Peek())
	if all == nil {
		all = map[string]Browser{}
	}
	b := all[lib]
	edit(&b)
	if b == (Browser{}) {
		delete(all, lib)
	} else {
		all[lib] = b
	}
	a.browsers.Set(all)
	a.persist()
}

// openURL は link をライブラリ lib の外部ブラウザで開く。
func (a *App) openURL(ctx *ui.Context, lib, link string) {
	if !canOpen(link) {
		return
	}
	var err error
	if path := a.browsers.Peek()[lib].Path; path != "" {
		err = exec.Command(path, link).Start()
	} else {
		err = mygo.Shell.OpenExternal(link)
	}
	if err != nil {
		ctx.Toast("ブラウザの起動に失敗しました：" + err.Error())
	}
}

// browserSettings は開いているライブラリのページの開き方。
func (a *App) browserSettings() {
	l := ui.Untrack(a.curLib)
	if l == nil {
		return
	}
	b := a.browsers.Peek()[l.ID]
	inner := ui.NewSignal(!b.Outside)
	ui.Watch(inner.Get, func(v, _ bool) { a.setBrowser(l.ID, func(b *Browser) { b.Outside = !v }) })
	chosen := ui.NewSignal(b.Path)
	ui.Watch(chosen.Get, func(v, prev string) {
		if v != otherBrowser {
			a.setBrowser(l.ID, func(b *Browser) { b.Path = v })
			return
		}
		chosen.Set(prev)
		a.pickBrowser(chosen.Set)
	})
	apps := installedBrowsers()
	options := func() []string {
		out := []string{""}
		for _, app := range apps {
			out = append(out, app.path)
		}
		if v := chosen.Get(); v != otherBrowser && !slices.Contains(out, v) {
			out = append(out, v)
		}
		return append(out, otherBrowser)
	}
	name := func(v string) string {
		switch v {
		case "":
			return "OS の既定"
		case otherBrowser:
			return "その他…"
		}
		for _, app := range apps {
			if app.path == v {
				return app.name
			}
		}
		return strings.TrimSuffix(filepath.Base(v), filepath.Ext(v))
	}
	ui.Column().Style(s.Gap(8)).Children(func() {
		ui.Text("「"+l.Info.Peek().Name+"」のブラウザ").Style(s.FontSize(fsControl), s.FontWeight(s.Medium))
		ui.Checkbox(inner, "内蔵ブラウザで開く")
		ui.Row().Style(rowC, s.Gap(8)).Children(func() {
			ui.Text("外部ブラウザ").Style(s.FontSize(fsControl), s.Grow(1))
			ui.SelectNamed(chosen, options, name).Label("外部ブラウザ").Style(s.Width(220))
		})
	})
}

func (a *App) pickBrowser(done func(path string)) {
	go func() {
		paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
			Parent: mainWindow, Title: "ブラウザの実行ファイルを選択",
			Filters: []mygo.FileFilter{{Name: "実行ファイル", Extensions: []string{"exe"}}},
		})
		if err != nil || len(paths) == 0 {
			return
		}
		a.post(func() { done(paths[0]) })
	}()
}
