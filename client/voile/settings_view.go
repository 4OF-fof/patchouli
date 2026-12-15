package main

import (
	"slices"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

var appearances = []Appearance{AppearanceSystem, AppearanceLight, AppearanceDark}

// settingsDialog は Voile の設定。ライブラリ・AI 機能・接続は Patchouli のウィンドウで行う。
func (a *App) settingsDialog() {
	ui.Dialog(a.settingsOpen, func(panel ui.Element) {
		panel.Label("設定").Style(dlgPanel, s.Width(440), s.Gap(16))
		ui.Text("設定").Style(s.FontSize(fsTitle), s.FontWeight(s.Bold))

		mode := ui.NewSignal(max(slices.Index(appearances, a.appearance.Peek()), 0))
		ui.Watch(mode.Get, func(i, _ int) {
			a.appearance.Set(appearances[i])
			a.persist()
		})
		ui.Column().Style(s.Gap(8)).Children(func() {
			ui.Text("配色").Style(s.FontSize(fsControl), s.FontWeight(s.Medium))
			ui.Segmented(mode, "OS に合わせる", "ライト", "ダーク").FillEqually().Label("配色")
		})

		ui.Column().Style(s.Gap(8)).Children(func() {
			ui.Row().Style(rowC).Children(func() {
				ui.Text("カードの高さ").Style(s.FontSize(fsControl), s.FontWeight(s.Medium), s.Grow(1))
				ui.Text(func() string { return countText(int(a.rowHeight.Get())) + " px" }).Style(s.FontSize(fsMeta), s.TextColor(cMuted))
			})
			ui.Slider(a.rowHeight, 80, 320).Label("カードの高さ")
		})
		ui.Watch(a.rowHeight.Get, func(_, _ float64) { a.persist() })

		ui.Column().Style(s.Gap(4)).Children(func() {
			ui.Checkbox(a.thumbAsJacket, "サムネイルをジャケットとして適用")
			ui.Text("音声のサムネイルを変更すると、ジャケットにも適用します。.mp3 と .flac はファイルのタグに画像を書き込みます。").
				Style(s.FontSize(fsMeta), s.TextColor(cMuted), s.LineHeight(1.5), s.PaddingLeft(24))
		})
		ui.Watch(a.thumbAsJacket.Get, func(_, _ bool) { a.persist() })

		ui.Box().Style(s.Height(1), s.Background(cLine))
		ui.Row().Style(rowC, s.Gap(8)).Children(func() {
			ui.Text("ライブラリ・AI 機能・接続の設定は Patchouli のウィンドウで行います。").Style(s.FontSize(fsMeta), s.TextColor(cMuted), s.Grow(1), s.LineHeight(1.5))
			ui.Button("開く").OnClick(func() { a.showCoreWindow("settings") })
		})
		ui.Row().Style(s.Justify(s.End)).Children(func() {
			ui.PrimaryButton("閉じる").OnClick(func() { a.settingsOpen.Set(false) })
		})
	})
}
