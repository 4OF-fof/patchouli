package kit

import (
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// 右の列の部品。Section で見出しを付けて区切り、欄は FieldBox の箱に 1 行ずつ並べる。

var (
	// Label は箱の行の左に置く欄の名前
	Label      = Both(func(p Palette) s.Color { return p.Ink.MixOklab(p.Muted, 0.625) })
	FieldLabel = s.Of(s.FontSize(FsControl), s.TextColor(Label), OneLine)
	AsideHead  = s.Of(s.FontSize(FsControl), s.FontWeight(s.Bold), s.TextColor(Ink), OneLine)
	BoxStyle   = s.Of(s.Radius(RField), s.Background(Fill), s.Overflow(s.Clip), s.NoShrink(true))
	// BoxLine は箱の中の行の区切り。最初の行の線は Lined が箱の外に出して隠す
	BoxLine = s.Of(s.BorderWidth(1, 0, 0, 0), s.BorderColor(Hair))
	BoxRow  = s.Of(RowC, BoxLine, s.Gap(10), s.Height(HRow+1), s.Padding(0, 12), s.NoShrink(true), s.FontSize(FsControl), s.TextColor(Ink),
		s.FocusWithin(s.Background(Hover)))
	BoxButton = s.Of(BoxRow, s.Cursor(s.CursorPointer), s.Hover(s.Background(Hover)), s.Pressed(s.Background(Hover)), ui.Animate(&ui.Transition{Animation: SpringLift}))
	BoxBlock  = s.Of(BoxLine, s.Gap(6), s.Padding(10, 12, 12), s.NoShrink(true), s.FocusWithin(s.Background(Hover)))
	BoxValue  = s.Of(s.Grow(1), s.MinWidth(0), s.TextAlign(s.End), OneLine)

	// RowInput・RowSelect・BlockArea は箱の行に置く、地も枠もない入力欄
	RowInput = s.Of(s.BorderWidth(0), s.Radius(0), s.Background(Transparent), s.Padding(0), s.Height(HRow), s.Grow(1), s.MinWidth(0), s.TextAlign(s.End),
		s.FontSize(FsControl), s.TextColor(Ink))
	RowSelect = s.Of(s.BorderWidth(0), s.Radius(0), s.Background(Transparent), s.Padding(0, 3, 0, 0), s.Height(HRow), s.Grow(1), s.Basis(0), s.MinWidth(0), s.NoShrink(false), s.Justify(s.End), s.Gap(12),
		s.FontSize(FsControl), s.TextColor(Ink), s.Cursor(s.CursorPointer), s.Hover(s.Background(Transparent)), s.Pressed(s.Background(Transparent)))
	BlockArea = s.Of(s.BorderWidth(0), s.Radius(0), s.Background(Transparent), s.Padding(0), s.MinHeight(0), s.Width(s.Fill),
		s.FontSize(FsControl), s.TextColor(Ink), s.LineHeight(1.6))

	LinkText = s.Of(s.FontSize(FsMeta), s.TextColor(AccentInk), s.Cursor(s.CursorPointer), s.NoShrink(true), s.Hover(s.TextColor(Ink)), OneLine)
)

// Section は見出しを付けたまとまり。tail は見出しの右端に出すもの。nil なら出さない。
func Section(title string, tail, body func()) ui.Element {
	var head ui.Element
	ui.Column().Style(s.Gap(8), s.NoShrink(true)).Children(func() {
		ui.Row().Style(RowC, s.Gap(8), s.Height(20)).Children(func() {
			head = ui.Text(title).Style(AsideHead, s.Grow(1), s.MinWidth(0))
			if tail != nil {
				tail()
			}
		})
		body()
	})
	return head
}

// FieldBox は欄を 1 行ずつ並べる箱。
func FieldBox(body func()) { Lined(body, BoxStyle) }

// Lined は上の罫線で区切った行を並べる。先頭の行の罫線は切り取って隠す。
// スクロールする枠の中に直接置くと罫線が枠の線と重なって二重に見えるため、切り取る箱を挟む。
func Lined(body func(), look ...s.Attr) {
	ui.Column().Style(append([]s.Attr{s.Overflow(s.Clip)}, look...)...).Children(func() {
		ui.Column().Style(s.Margin(-1, 0, 0, 0)).Children(body)
	})
}

// BoxField は左に名前、右に入力を置く行。
func BoxField(label string, body func()) ui.Element {
	return ui.Row().Style(BoxRow).Children(func() {
		ui.Text(label).Style(FieldLabel, s.NoShrink(true))
		ui.Row().Style(RowC, s.Gap(8), s.Grow(1), s.Basis(0), s.MinWidth(0), s.Justify(s.End)).Children(body)
	})
}

// BoxChips は左に名前、右に札を並べる行。札がなければ「なし」を出す。faint が true の間は薄く出して操作させず、nil なら常に操作できる。tail は右端に出すもの。
func BoxChips(label string, count func() int, faint func() bool, chips, tail func()) ui.Element {
	if faint == nil {
		faint = func() bool { return false }
	}
	return ui.Row().Style(BoxLine, s.Align(s.Start), s.Gap(10), s.MinHeight(HRow+1), s.Padding(0, 12), s.NoShrink(true), s.FontSize(FsControl)).Children(func() {
		ui.Row().Style(RowC, s.Height(HRow), s.NoShrink(true)).Children(func() { ui.Text(label).Style(FieldLabel, s.When(faint, s.TextColor(Muted))) })
		ui.Row().Style(RowC, s.Justify(s.End), s.Wrap(true), s.Gap(6), s.Grow(1), s.Basis(0), s.MinWidth(0), s.MinHeight(HRow), s.Padding(6, 0)).Disabled(faint).Children(func() {
			ui.Show(func() bool { return count() == 0 }, func() {
				ui.Text("なし").Style(s.Height(28), s.LineHeight(28.0/FsControl), s.TextColor(Muted), s.MinWidth(0), OneLine)
			})
			chips()
		})
		if tail != nil {
			ui.Row().Style(RowC, s.Height(HRow), s.NoShrink(true)).Children(tail)
		}
	})
}

// PlusButton は箱の行の右端に置く追加のボタン。
func PlusButton(label, tip string) ui.Element {
	return ui.Box().Style(IconButtonSmall, s.Margin(0, -5, 0, -5)).Label(label).Tooltip(tip).Children(func() { ui.Icon(IcPlus).Style(s.FontSize(15)) })
}

// BoxArea は名前の下に、複数行の入力を置く行。
func BoxArea(label string, body func()) {
	ui.Column().Style(BoxBlock).Children(func() {
		ui.Text(label).Style(FieldLabel)
		body()
	})
}

// BoxPick は値をクリックして選ぶ行。値がないときの文は muted で薄く出す。
func BoxPick(label string, value func() string, muted func() bool, icon *ui.SVG) ui.Element {
	return ui.Row().Style(BoxButton).Label(label).Children(func() {
		ui.Text(label).Style(FieldLabel, s.NoShrink(true))
		ui.Text(value).Style(BoxValue, s.When(muted, s.TextColor(Muted)))
		ui.Icon(icon).Style(ControlIcon, s.TextColor(Ink3), s.NoShrink(true))
	})
}

// BoxInfo は値を読むだけの行。長い値は名前の下に折り返す。
func BoxInfo(label, value string) {
	if value == "" {
		return
	}
	if len([]rune(label))*2+TextCells(value) > 40 {
		BoxArea(label, func() {
			ui.Text(value).Style(s.FontSize(FsControl), s.TextColor(Ink2), s.LineHeight(1.55), s.SingleLine(false)).Selectable()
		})
		return
	}
	BoxField(label, func() {
		ui.Text(value).Style(BoxValue, s.TextColor(Ink)).Selectable()
	})
}

// TextCells は半角を 1、全角を 2 と数えた長さ。
func TextCells(v string) int {
	n := 0
	for _, r := range v {
		if n++; r > 0xff {
			n++
		}
	}
	return n
}

// Segmented は横並びの切り替え。選んでいるものだけ地を明るくする。幅を広げて置いたときは余りを選択肢に分ける。
func Segmented(sel *ui.Signal[int], labels ...string) *ui.ChoiceElement {
	el := ui.Segmented(sel, labels...)
	el.Style(s.Height(HControl), s.Padding(3), s.Gap(0), s.Radius(RField), s.BorderWidth(0), s.Background(Fill), s.FontSize(FsControl))
	for i := range labels {
		el.Choice(i).Style(s.Grow(1), s.Basis(s.Auto), s.Justify(s.Center), s.Padding(0, 12), s.Radius(RMd), s.TextColor(Ink3), s.Hover(s.Background(Transparent), s.TextColor(Ink)), s.Pressed(s.Background(Hover)),
			s.Checked(s.Background(FillStrong), s.TextColor(Ink), s.Shadow(s.BoxShadow{})))
	}
	return el
}
