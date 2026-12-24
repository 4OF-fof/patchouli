package kit

import (
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// padTiles は真ん中の一覧の左右の余白。
const padTiles = 14

// 真ん中のカードの一覧の部品。TileScroll の中に TileSection を並べ、中身を TileGrid か CardGrid の格子に置く。
var (
	// Face は重なる中身を隠す行の地、FaceOn は選んでいるものの地。どちらも透けない。Well は画像を載せる枠の地
	Face   = Paper
	FaceOn = Both(func(p Palette) s.Color { return p.Paper.MixOklab(p.Ink, p.AccentSoft) })
	Well   = Both(func(p Palette) s.Color { return p.Stage })

	HeadLabel = s.Of(s.FontSize(FsControl), s.FontWeight(s.Bold), s.TextColor(Ink))
	CountMeta = s.Of(s.FontSize(FsMeta), s.TextColor(Muted), s.NoShrink(true), OneLine)

	tilePage = s.Of(s.Padding(14, padTiles, 40), s.Gap(20))
	TileGrid = s.Of(s.Columns(s.RepeatAutoFill(s.Fr(1).Min(128))), s.Gap(6), s.Align(s.Start))
	// CardGrid は文字だけのカードの格子
	CardGrid = s.Of(s.Columns(s.RepeatAutoFill(s.Fr(1).Min(230))), s.Gap(10), s.Padding(0, 6), s.Align(s.Start))
	Tile     = s.Of(s.Gap(6), s.Padding(5), s.Radius(RLg), s.MinWidth(0), s.BorderWidth(1), s.BorderColor(Transparent), s.Cursor(s.CursorPointer),
		s.Hover(s.Background(Hover)), s.Pressed(s.Scale(0.99)), ui.Animate(&ui.Transition{Animation: MoveLift}))
	TileOn    = s.Of(s.Background(FaceOn), s.BorderColor(Accent), s.Hover(s.Background(FaceOn)))
	TileImage = s.Of(s.Width(s.Fill), s.AspectRatio(1), s.Radius(RField), s.Overflow(s.Clip))
	TileName  = s.Of(s.FontSize(FsControl), s.TextColor(Ink2), OneLine)
	TileMeta  = s.Of(s.FontSize(FsMeta), s.TextColor(Muted), OneLine)
	CardFace  = s.Of(s.Gap(6), s.Padding(11, 13), s.Radius(RLg), s.MinWidth(0), s.BorderWidth(1), s.BorderColor(Line), s.Cursor(s.CursorPointer),
		s.Hover(s.BorderColor(LineStrong), s.Background(Hover)), s.Pressed(s.Scale(0.99)), ui.Animate(&ui.Transition{Animation: MoveLift}))
	CardOn = s.Of(s.Background(FaceOn), s.BorderColor(Faint), s.Hover(s.Background(FaceOn), s.BorderColor(Faint)))

	// ListRows は 1 件を 1 行で出す一覧。行は線だけで区切り、真ん中の端から端まで広げる
	ListRows = s.Of(s.Margin(0, -padTiles))
	ListRow  = s.Of(RowC, s.Gap(10), s.Height(HList), s.Padding(0, padTiles+6), s.MinWidth(0), s.NoShrink(true), s.BorderWidth(0, 0, 1, 0), s.BorderColor(Line),
		s.FontSize(FsControl), s.TextColor(Ink), s.Cursor(s.CursorPointer), s.Hover(s.Background(Hover)), FaceMotion)
	ListRowOn = s.Of(s.Background(AccentSoft), s.Hover(s.Background(AccentSoft)))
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
