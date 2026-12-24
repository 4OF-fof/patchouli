package kit

import (
	"slices"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// 右の列の部品。Section で折りたためる見出しを付けて線で区切り、欄は FieldBox に 1 行ずつ並べる。欄は左に名前、そのすぐ右に値を置く。

var (
	// Label は行の左に置く欄の名前の色
	Label      = Both(func(p Palette) s.Color { return p.Ink.MixOklab(p.Muted, 0.625) })
	FieldLabel = s.Of(s.MinWidth(WLabel), s.NoShrink(true), s.FontSize(FsMeta), s.TextColor(Label), s.LineHeight(22.0/FsMeta), OneLine)
	AsideHead  = s.Of(s.FontSize(FsControl), s.FontWeight(s.Bold), s.TextColor(Ink), OneLine)

	// SectionBox・SectionRow・SectionTitle・SectionMark は節の枠・見出しの行・押せる題名・開閉の印。開閉の決まりがほかと違う節を作るときに使う
	SectionBox   = s.Of(s.Padding(6, 0, 10), s.BorderWidth(1, 0, 0, 0), s.BorderColor(LineStrong), s.NoShrink(true))
	SectionRow   = s.Of(RowC, s.Gap(8), s.MinHeight(HSide), s.NoShrink(true))
	SectionTitle = s.Of(SectionHead, RowC, s.Height(HSide), s.Gap(4), s.Grow(1), s.MinWidth(0))
	SectionMark  = s.Of(Center, s.FontSize(12), ui.Animate(&ui.Transition{Animation: MoveLift, Pose: true}))

	// BoxStyle は押せる欄や複数行の入力を囲む枠
	BoxStyle = s.Of(s.Radius(RField), s.BorderWidth(1), s.BorderColor(LineStrong), s.Overflow(s.Clip), s.NoShrink(true))
	// BoxLine は囲んだ箱の中の行の区切り。最初の行の線は Lined が箱の外に出して隠す
	BoxLine = s.Of(s.BorderWidth(1, 0, 0, 0), s.BorderColor(Hair))
	// BoxRow はホバーと入力中の地を、文字の左右に 8 はみ出して付ける
	BoxRow = s.Of(RowC, s.Gap(8), s.MinHeight(HRow), s.Margin(0, -8), s.Padding(0, 8), s.Radius(RSm), s.NoShrink(true), s.FontSize(FsControl), s.TextColor(Ink),
		s.FocusWithin(s.Background(Hover)))
	BoxButton = s.Of(BoxRow, s.Cursor(s.CursorPointer), s.Hover(s.Background(Hover)), s.Pressed(s.Background(Hover)), FaceMotion)
	BoxBlock  = s.Of(s.Gap(4), s.Padding(2, 0, 6), s.NoShrink(true))
	BoxValue  = s.Of(s.Grow(1), s.MinWidth(0), OneLine)

	// RowInput・RowSelect・BlockArea は行に置く、地も枠もない入力欄
	RowInput = s.Of(s.BorderWidth(0), s.Radius(0), s.Background(Transparent), s.Padding(0), s.Height(HRow), s.MinHeight(0), s.Grow(1), s.MinWidth(0),
		s.FontSize(FsControl), s.TextColor(Ink))
	RowSelect = s.Of(s.BorderWidth(0), s.Radius(0), s.Background(Transparent), s.Padding(0), s.Height(HRow), s.MinHeight(0), s.Grow(1), s.Basis(0), s.MinWidth(0), s.NoShrink(false), s.Gap(8),
		s.FontSize(FsControl), s.TextColor(Ink), s.Cursor(s.CursorPointer), s.Hover(s.Background(Transparent)), s.Pressed(s.Background(Transparent)))
	BlockArea = s.Of(s.BorderWidth(0), s.Radius(0), s.Background(Transparent), s.Padding(0), s.MinHeight(0), s.Width(s.Fill),
		s.FontSize(FsControl), s.TextColor(Ink), s.LineHeight(1.6))

	LinkText = s.Of(s.FontSize(FsMeta), s.TextColor(AccentInk), s.Cursor(s.CursorPointer), s.NoShrink(true), s.Hover(s.TextColor(Ink)), OneLine)
)

// folds は節の開閉。畳んだ節の題名はアプリの設定が持ち、KeepFolds で読み書きの口だけを受け取る。
var folds = struct {
	read func() []string
	save func([]string)
	open map[string]*ui.Signal[bool]
}{open: map[string]*ui.Signal[bool]{}}

// KeepFolds は畳んだ節を覚える所を決める。画面を作る前に 1 回呼ぶ。
func KeepFolds(read func() []string, save func([]string)) {
	folds.read, folds.save = read, save
	clear(folds.open)
}

// Fold は key の節が開いているか。変わると覚える。部品を作る所で呼ぶ。
func Fold(key string) *ui.Signal[bool] {
	kept := func() []string {
		if folds.read == nil {
			return nil
		}
		return ui.Untrack(folds.read)
	}
	open := folds.open[key]
	if open == nil {
		open = ui.NewSignal(!slices.Contains(kept(), key))
		folds.open[key] = open
	}
	ui.Watch(open.Get, func(v, _ bool) {
		list := kept()
		if folds.save == nil || slices.Contains(list, key) != v {
			return
		}
		list = slices.DeleteFunc(slices.Clone(list), func(t string) bool { return t == key })
		if !v {
			list = append(list, key)
		}
		folds.save(list)
	})
	return open
}

// Section は折りたためる節。畳んだ節は題名ごとに覚え、ほかの項目でも畳んでおく。tail は見出しの右端に出すもの。nil なら出さない。
func Section(title string, tail, body func()) ui.Element {
	return FoldSection(Fold(title), title, tail, body)
}

// FoldSection は開閉を open で持つ節。見出しを返す。
func FoldSection(open *ui.Signal[bool], title string, tail, body func()) ui.Element {
	made := open.Peek()
	var head ui.Element
	ui.Column().Style(SectionBox).Children(func() {
		var part *ui.CollapsibleParts
		ui.Row().Style(SectionRow).Children(func() {
			part = ui.CollapsibleBase(open)
			head = part.Trigger.Style(SectionTitle, PressPart).Label(title).Children(func() {
				ui.Box().Style(SectionMark, s.When(open.Get, s.Rotate(90))).Children(func() { ui.Icon(IcChevR) })
				ui.Text(title).Style(s.MinWidth(0), OneLine)
			})
			if tail != nil {
				ui.Show(open.Get, tail)
			}
		})
		part.Panel(func(panel ui.Element) {
			panel.Style(FoldIn)
			if made {
				// 項目を選び直すたびに節が開く動きをしないようにする
				panel.Style(s.Enter())
				made = false
			}
			body()
		})
	})
	return head
}

// Part は折りたたまない節。ダイアログの中や、いつも出しておくものに使う。
func Part(title string, tail, body func()) ui.Element {
	var head ui.Element
	ui.Column().Style(SectionBox).Children(func() {
		ui.Row().Style(SectionRow).Children(func() {
			head = ui.Text(title).Style(SectionHead, s.Grow(1), s.MinWidth(0))
			if tail != nil {
				tail()
			}
		})
		body()
	})
	return head
}

// RowSection は見出しのない節。前の節と線で区切って、欄だけを並べる。
func RowSection(body func()) ui.Element {
	return ui.Column().Style(SectionBox).Children(body)
}

// FieldBox は欄を 1 行ずつ並べる。
func FieldBox(body func()) { ui.Column().Style(s.NoShrink(true)).Children(body) }

// FrameBox は欄を枠で囲む。右の列の下端のように、節の外に置く欄に使う。
func FrameBox(body func()) ui.Element {
	return ui.Column().Style(BoxStyle, s.Padding(2, 10)).Children(body)
}

// Lined は上の罫線で区切った行を並べる。先頭の行の罫線は切り取って隠す。
// スクロールする枠の中に直接置くと罫線が枠の線と重なって二重に見えるため、切り取る箱を挟む。
func Lined(body func(), look ...s.Attr) {
	ui.Column().Style(append([]s.Attr{s.Overflow(s.Clip)}, look...)...).Children(func() {
		ui.Column().Style(s.Margin(-1, 0, 0, 0)).Children(body)
	})
}

// BoxField は左に名前、その右に入力を置く行。
func BoxField(label string, body func()) ui.Element {
	return ui.Row().Style(BoxRow).Children(func() {
		ui.Text(label).Style(FieldLabel)
		ui.Row().Style(RowC, s.Gap(8), s.Grow(1), s.Basis(0), s.MinWidth(0)).Children(body)
	})
}

// BoxChips は左に名前、その右に札を並べる行。札がなければ「なし」を出す。faint が true の間は薄く出して操作させず、nil なら常に操作できる。tail は右端に出すもの。
func BoxChips(label string, count func() int, faint func() bool, chips, tail func()) ui.Element {
	if faint == nil {
		faint = func() bool { return false }
	}
	return ui.Row().Style(s.Align(s.Start), s.Gap(8), s.MinHeight(HRow), s.Padding(2, 0), s.NoShrink(true), s.FontSize(FsControl)).Children(func() {
		ui.Text(label).Style(FieldLabel)
		ui.Row().Style(RowC, s.Wrap(true), s.Gap(6), s.Grow(1), s.Basis(0), s.MinWidth(0), s.MinHeight(HTag)).Disabled(faint).Children(func() {
			ui.Show(func() bool { return count() == 0 }, func() {
				ui.Text("なし").Style(s.LineHeight(22.0/FsControl), s.TextColor(Muted), s.MinWidth(0), OneLine)
			})
			chips()
		})
		if tail != nil {
			ui.Row().Style(RowC, s.Height(HTag), s.NoShrink(true)).Children(tail)
		}
	})
}

// PlusButton は行の右端に置く追加のボタン。
func PlusButton(label, tip string) ui.Element {
	return ui.Box().Style(IconButtonSmall, s.Margin(-1, -5, -1, -5)).Label(label).Tooltip(tip).Children(func() { ui.Icon(IcPlus).Style(s.FontSize(15)) })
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
		ui.Text(label).Style(FieldLabel)
		ui.Text(value).Style(BoxValue, s.When(muted, s.TextColor(Muted)))
		ui.Icon(icon).Style(ControlIcon, s.TextColor(Ink3), s.NoShrink(true))
	})
}

// BoxInfo は値を読むだけの行。長い値は名前の右で折り返す。
func BoxInfo(label, value string) {
	if value == "" {
		return
	}
	ui.Row().Style(s.Align(s.Start), s.Gap(8), s.MinHeight(HRow), s.Padding(2, 0), s.NoShrink(true)).Children(func() {
		ui.Text(label).Style(FieldLabel)
		ui.Text(value).Style(s.Grow(1), s.Basis(0), s.MinWidth(0), s.FontSize(FsControl), s.TextColor(Ink), s.LineHeight(22.0/FsControl), s.SingleLine(false)).Selectable()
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
	el.Style(s.Height(HControl), s.Padding(2), s.Gap(0), s.Radius(RField), s.BorderWidth(1), s.BorderColor(LineStrong), s.Background(Transparent), s.FontSize(FsControl))
	for i := range labels {
		el.Choice(i).Style(s.Grow(1), s.Basis(s.Auto), s.Justify(s.Center), s.Padding(0, 10), s.Radius(RSm), s.TextColor(Ink3), s.Hover(s.Background(Transparent), s.TextColor(Ink)), s.Pressed(s.Background(Hover)),
			s.Checked(s.Background(FillStrong), s.TextColor(Ink), s.Shadow(s.BoxShadow{})))
	}
	return el
}

// Switch はオンとオフの切り替え。つまみを地と反対の色にする。myGo の切り替えはつまみがいつも白で、明るい主の色では見分けられない。
func Switch(on *ui.Signal[bool], label string) ui.Element {
	el := ui.SwitchBase(on).Label(label).Style(RowC, s.Gap(8), s.NoShrink(true), s.Cursor(s.CursorPointer))
	el.Children(func() {
		ui.Box().Style(s.Width(32), s.Height(18), s.Padding(3), s.Radius(9), s.NoShrink(true), s.Background(FillHover), FaceMotion, s.When(on, s.Background(Accent))).Children(func() {
			ui.Box().Style(s.Width(12), s.Height(12), s.Radius(6), s.Background(Ink3), ui.Animate(&ui.Transition{Animation: MoveLift, Pose: true}),
				s.When(on, s.Background(Paper), s.X(14)))
		})
		if label != "" {
			ui.Text(label)
		}
	})
	return el
}
