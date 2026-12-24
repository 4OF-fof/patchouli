package kit

import (
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// 真ん中のカードの一覧の部品。TileScroll の中に TileSection を並べ、中身を TileGrid か CardGrid の格子に置く。
var (
	// Face はカードの地、FaceOn は選んでいるカードの地、Well は画像を載せる枠の地
	Face   = s.LightDark(s.Hex("#f1f1f1"), s.Hex("#252525"))
	FaceOn = s.LightDark(s.Hex("#e3eaef"), s.Hex("#2c3236"))
	Well   = s.LightDark(s.Hex("#e9e9e9"), s.Hex("#191919"))

	HeadLabel = s.Of(s.FontSize(FsControl), s.FontWeight(s.Bold), s.TextColor(Ink))
	CountMeta = s.Of(s.FontSize(FsMeta), s.TextColor(Muted), s.NoShrink(true), OneLine)

	tilePage = s.Of(s.Padding(16, 14, 40), s.Gap(22))
	TileGrid = s.Of(s.Columns(s.RepeatAutoFill(s.Fr(1).Min(128))), s.Gap(6), s.Align(s.Start))
	// CardGrid は文字だけのカードの格子
	CardGrid = s.Of(s.Columns(s.RepeatAutoFill(s.Fr(1).Min(230))), s.Gap(10), s.Padding(0, 6), s.Align(s.Start))
	Tile     = s.Of(s.Gap(6), s.Padding(5), s.Radius(RLg), s.MinWidth(0), s.BorderWidth(1), s.BorderColor(Transparent), s.Cursor(s.CursorPointer),
		s.Hover(s.Background(Hover)), s.Pressed(s.Scale(0.99)), ui.Animate(&ui.Transition{Animation: SpringLift}))
	TileOn    = s.Of(s.Background(FaceOn), s.BorderColor(Accent), s.Hover(s.Background(FaceOn)))
	TileImage = s.Of(s.Width(s.Fill), s.AspectRatio(1), s.Radius(RField), s.Overflow(s.Clip))
	TileName  = s.Of(s.FontSize(FsControl), s.TextColor(Ink2), OneLine)
	TileMeta  = s.Of(s.FontSize(FsMeta), s.TextColor(Muted), OneLine)
	CardFace  = s.Of(s.Gap(6), s.Padding(12, 14), s.Radius(RLg), s.MinWidth(0), s.Background(Face), s.BorderWidth(1), s.BorderColor(Transparent), s.Cursor(s.CursorPointer),
		s.Hover(s.BorderColor(LineStrong)), s.Pressed(s.Scale(0.99)), ui.Animate(&ui.Transition{Animation: SpringLift}))
	CardOn = s.Of(s.Background(FaceOn), s.BorderColor(Accent), s.Hover(s.BorderColor(Accent)))
)

// TileScroll は真ん中のカードの一覧を縦に送る。
func TileScroll(body func()) ui.Element {
	return ui.ScrollView().Style(s.Grow(1), s.MinHeight(0)).Children(func() {
		ui.Column().Style(tilePage).Children(body)
	})
}

// TileSection は件数を付けた見出しと、その右の操作と、カードの格子。
func TileSection(title func() string, count func() string, right, body func()) ui.Element {
	return ui.Column().Style(s.Gap(8)).Children(func() {
		TileHead(title, count, right)
		body()
	})
}

func TileHead(title func() string, count func() string, right func()) ui.Element {
	return ui.Row().Style(RowC, s.Gap(8), s.MinHeight(HSmall), s.Padding(0, 6)).Children(func() {
		ui.Text(title).Style(HeadLabel, s.MinWidth(0), OneLine)
		ui.Text(count).Style(CountMeta)
		ui.Box().Style(s.Grow(1))
		if right != nil {
			right()
		}
	})
}

// TileNote は格子に並べるものがないときの文。
func TileNote(text func() string) {
	ui.Text(text).Style(s.FontSize(FsControl), s.TextColor(Muted), s.Padding(0, 6), s.LineHeight(1.6), s.SingleLine(false))
}
