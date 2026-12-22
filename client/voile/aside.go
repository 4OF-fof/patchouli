package main

import (
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

const hPreview = 216

var (
	previewBox = s.Of(s.Height(hPreview), s.NoShrink(true), s.Margin(16, 16, 0), s.Radius(rMd), s.Overflow(s.Clip), s.Background(cStage))
	// detailPage は右の列の中身。項目が変わるたびに入れ替わる
	detailPage = s.Of(s.Grow(1), s.MinHeight(0), fadeSwap)
)

type asideKey struct {
	id   string
	many bool
}

// aside は一覧の右の列。1 件なら見本と詳細、複数なら重ねた見本とまとめた値を出す。
func (a *App) aside() {
	ui.Column().Style(detailBox).Children(func() {
		ui.DynamicOn(func() asideKey {
			if a.pickCount() > 1 {
				return asideKey{many: true}
			}
			return asideKey{id: a.selected.Get()}
		}, func(k asideKey) {
			if k.many {
				ui.Column().Style(detailPage).Children(a.manyDetails)
				return
			}
			it := a.item(k.id)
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
				a.details(k.id, nil)
			})
		})
	})
}
