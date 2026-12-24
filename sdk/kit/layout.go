package kit

import (
	"math"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// 並べ方だけの書式。色や寸法は持たない。
var (
	Full    = s.Of(s.Width(s.Fill), s.Height(s.Fill))
	AbsFill = s.Of(s.Position(s.Absolute), s.Top(0), s.Right(0), s.Bottom(0), s.Left(0))
	RowC    = s.Of(s.Direction(s.Horizontal), s.Align(s.Center))
	Center  = s.Of(s.Align(s.Center), s.Justify(s.Center))
	OneLine = s.SingleLine(true)
)

// BesideText は文字の横に置くアイコンとスピナーの大きさと位置。text は横の文字の書式、size は大きさ。
// 文字は基準線を画素に合わせて描かれるため、アイコンを基準線から整数の距離に置き、行が画素の途中にあっても文字と同じに丸められるようにする。
// 箱の高さを文字の行と同じにして行の中での位置をそろえ、中心を日本語の文字の濃さの中心（基準線から文字の大きさの 0.37 倍上）に合わせる。
func BesideText(text s.Attr, size float32) s.Attr {
	return s.Dynamic(func() s.Attr {
		l := ui.ShapeText("画", text, 0)
		line := l.Lines[0]
		top := line.Baseline - float32(math.Round(float64(0.37*l.Params.Style.Size+size/2)))
		return s.Of(s.FontSize(size), s.Width(size), s.Height(size), s.NoShrink(true), s.Margin(top, 0, line.Height-size-top, 0))
	})
}

// EdgeScroll は余白 pad の付いた箱の中で縦に送る。送り棒を箱の端に出すため、左右の余白まで広げて、中身に同じ余白を付け直す。
func EdgeScroll(pad float32, style s.Attr, body func()) ui.Element {
	el := ui.ScrollView().Style(Bleed(pad), style)
	el.Children(func() {
		ui.Column().Style(s.Padding(0, pad)).Children(body)
	})
	return el
}

// Bleed は余白 pad の付いた箱の中の送る一覧を、左右の余白まで広げる。
func Bleed(pad float32) s.Attr { return s.Margin(0, -pad) }
