package main

import (
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

var (
	previewBox = s.Of(s.Height(216), s.NoShrink(true), s.Margin(16, 16, 0), s.Radius(rMd), s.Overflow(s.Clip), s.Background(cStage))
	// detailPage は右の列の中身。項目が変わるたびに入れ替わる
	detailPage = s.Of(s.Grow(1), s.MinHeight(0), fadeSwap)
)

// aside は一覧の右の列。選んでいる項目の見本と詳細を出す。
func (a *App) aside() {
	ui.Column().Style(detailBox).Children(func() {
		ui.DynamicOn(a.selected.Get, func(id string) {
			it := a.item(id)
			if it == nil {
				ui.Column().Style(detailPage, center, s.Padding(24)).Children(func() {
					ui.Text("項目を選択すると、ここに詳細を表示します").Style(s.FontSize(fsMeta), s.TextColor(cMuted), s.LineHeight(1.6))
				})
				return
			}
			ui.Column().Style(detailPage).Children(func() {
				ui.Box().Style(previewBox).Children(func() {
					a.thumbPic(it, wDetail, nil, true, func() { a.tile(it) })
				})
				a.details(id)
			})
		})
	})
}
