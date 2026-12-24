package kit

import (
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// 左の列の部品。左の列には移動だけを置き、下端にライブラリの切り替えと設定を置く。
var (
	SideBox = s.Of(s.Position(s.Absolute), s.Top(0), s.Bottom(0), s.Left(0), s.Width(WSide), s.Background(Side), s.BorderWidth(0, 1, 0, 0), s.BorderColor(Line),
		ui.Animate(&ui.Transition{Animation: SpringSoft, Pose: true}), s.Enter(s.X(-WSide)), s.Exit(s.X(-WSide)))
	SideRow = s.Of(RowC, s.Height(HSide), s.NoShrink(true), s.Gap(8), s.Padding(0, 8), s.Margin(0, 8), s.Radius(RMd),
		s.FontSize(FsControl), s.TextColor(Ink2), PressFace, OneLine, s.Pressed(s.Scale(0.99)))
	SideRowOn = s.Of(ChosenFace, s.TextColor(Ink), s.Hover(s.TextColor(Ink)))
	// SideRowBig は 2 行の行
	SideRowBig = s.Of(SideRow, s.Height(HSideBig))
	SideIcon   = s.Of(HeadIcon, s.TextColor(Muted), s.NoShrink(true))
	SideMeta   = s.Of(s.FontSize(FsTiny), s.TextColor(Muted), s.NoShrink(true), OneLine)
	SideHead   = s.Of(RowC, s.Height(HSide), s.NoShrink(true), s.Gap(4), s.Padding(0, 10, 0, 16), s.Margin(10, 0, 2))
	// SectionHead は左の列の段と、一覧の段の見出しの文字
	SectionHead = s.Of(s.FontSize(FsTiny), s.FontWeight(s.Bold), s.TextColor(Muted), s.LetterSpacing(0.4), OneLine)
	Twisty      = s.Of(s.Width(14), s.Height(14), s.FontSize(12), s.TextColor(Faint), s.NoShrink(true), Center,
		ui.Animate(&ui.Transition{Animation: SpringLift, Pose: true}))
	Dot = s.Of(s.Width(8), s.Height(8), s.Radius(4), s.NoShrink(true))
)

// SideFrame は左の列の骨組み。top は左上のボタンの右、body は送る部分、foot は下端の行。
func SideFrame(top, body, foot func()) {
	ui.Column().Style(SideBox).Children(func() {
		ui.Row().DragWindow().Style(RowC, s.Height(HTitle), s.NoShrink(true), s.Justify(s.End), s.Padding(0, 8)).Children(top)
		ui.ScrollView().Style(s.Grow(1), s.MinHeight(0)).Children(func() {
			ui.Column().Style(s.Padding(0, 0, 16)).Children(body)
		})
		ui.Box().Style(s.Height(1), s.Background(Line), s.NoShrink(true))
		ui.Row().Style(RowC, s.Height(HMain), s.NoShrink(true), s.Gap(4), s.Padding(0, 8)).Children(foot)
	})
}

// PlaceRow は左の列の、ページへ移る行。meta は右端の件数で、空なら出さない。
func PlaceRow(icon *ui.SVG, name string, on func() bool, meta func() string, open func()) ui.Element {
	return ui.Row().Style(SideRow, s.When(on, SideRowOn)).Label(name).OnClick(open).Children(func() {
		ui.Icon(icon).Style(SideIcon, s.When(on, s.TextColor(AccentInk)))
		ui.Text(name).Style(s.Grow(1), s.MinWidth(0), OneLine)
		if meta != nil {
			ui.Text(meta).Style(SideMeta)
		}
	})
}

// SettingsButton は左の列の下端の設定のボタン。
func SettingsButton(open func()) {
	ui.Box().Style(IconButton).Label("設定").Tooltip("設定（Ctrl ,）").OnClick(open).
		Children(func() { ui.Icon(IcSettings).Style(s.FontSize(16)) })
}
