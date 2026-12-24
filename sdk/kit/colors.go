// Package kit は、左の列・真ん中・右の列で組む myGo のアプリの共通の部品。
// 配色・寸法・動き・アイコンと、窓・3 つの列・右の列の箱・ポップオーバー・ダイアログ・知らせを持つ。
package kit

import (
	"hash/fnv"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// Palette は配色の元の色。ほかの色はここから Colors が作る。
type Palette struct {
	Stage, Side, Paper, Card, Line, Ink, Muted, Accent, Folder, Danger, Ok s.Color
	Hover, AccentSoft                                                      float32
	Scrim                                                                  s.Color
}

var (
	Dark = Palette{
		Stage: s.Hex("#0a0b0d"), Side: s.Hex("#0d0e10"), Paper: s.Hex("#121316"), Card: s.Hex("#1a1c20"),
		Line: s.Hex("#22252a"), Ink: s.Hex("#eceef2"), Muted: s.Hex("#8a909b"),
		Accent: s.Hex("#eceef2"), Folder: s.Hex("#e8a55b"), Danger: s.Oklch(0.69, 0.15, 25), Ok: s.Oklch(0.7, 0.12, 158),
		Hover: 0.05, AccentSoft: 0.085, Scrim: s.RGBA(4, 5, 7, 0.66),
	}
	Light = Palette{
		Stage: s.Hex("#eceef1"), Side: s.Hex("#f4f5f7"), Paper: s.Hex("#ffffff"), Card: s.Hex("#f8f9fa"),
		Line: s.Hex("#e6e8ec"), Ink: s.Hex("#15171c"), Muted: s.Hex("#666c77"),
		Accent: s.Hex("#15171c"), Folder: s.Hex("#a85d10"), Danger: s.Oklch(0.54, 0.17, 25), Ok: s.Oklch(0.5, 0.12, 158),
		Hover: 0.045, AccentSoft: 0.07, Scrim: s.RGBA(10, 12, 18, 0.3),
	}
)

// Both は f が元の色から作る色を、ライトとダークの組にする。パッケージの変数にだけ使う。
func Both(f func(p Palette) s.Color) s.Color { return s.LightDark(f(Light), f(Dark)) }

// 名前と使う所。Stage は画像や本文を載せる台、Side は左の列、Paper は上の帯・真ん中・右の列、Card はポップオーバー、
// Fill は塗った面の地、FillStrong は切り替えで選んでいるものの地、FillHover はボタンのホバーの地、Hair は囲んだ箱の行の区切り。
var (
	Stage       = Both(func(p Palette) s.Color { return p.Stage })
	Side        = Both(func(p Palette) s.Color { return p.Side })
	Paper       = Both(func(p Palette) s.Color { return p.Paper })
	Card        = Both(func(p Palette) s.Color { return p.Card })
	Line        = Both(func(p Palette) s.Color { return p.Line })
	LineStrong  = Both(func(p Palette) s.Color { return p.Line.MixOklab(p.Ink, 0.12) })
	Ink         = Both(func(p Palette) s.Color { return p.Ink })
	Ink2        = Both(func(p Palette) s.Color { return p.Ink.MixOklab(p.Muted, 0.28) })
	Ink3        = Both(func(p Palette) s.Color { return p.Ink.MixOklab(p.Muted, 0.7) })
	Muted       = Both(func(p Palette) s.Color { return p.Muted })
	Faint       = Both(func(p Palette) s.Color { return p.Muted.MixOklab(p.Paper, 0.34) })
	Accent      = Both(func(p Palette) s.Color { return p.Accent })
	AccentSoft  = Both(func(p Palette) s.Color { return p.Accent.Alpha(p.AccentSoft) })
	AccentInk   = Both(func(p Palette) s.Color { return p.Accent.MixOklab(p.Ink, 0.63) })
	Folder      = Both(func(p Palette) s.Color { return p.Folder })
	Danger      = Both(func(p Palette) s.Color { return p.Danger })
	DangerSoft  = Both(func(p Palette) s.Color { return p.Danger.Alpha(0.12) })
	Ok          = Both(func(p Palette) s.Color { return p.Ok })
	Hover       = Both(func(p Palette) s.Color { return p.Ink.Alpha(p.Hover) })
	Fill        = Both(func(p Palette) s.Color { return p.Ink.Alpha(0.045) })
	FillStrong  = Both(func(p Palette) s.Color { return p.Ink.Alpha(0.09) })
	FillHover   = Both(func(p Palette) s.Color { return p.Ink.Alpha(0.13) })
	Hair        = Both(func(p Palette) s.Color { return p.Ink.Alpha(0.06) })
	TagBg       = Both(func(p Palette) s.Color { return p.Ink.Alpha(0.03) })
	TagLine     = Both(func(p Palette) s.Color { return p.Line.MixOklab(p.Ink, 0.12) })
	TagInk      = Both(func(p Palette) s.Color { return p.Ink.MixOklab(p.Muted, 0.45) })
	FolderBg    = Both(func(p Palette) s.Color { return p.Folder.Alpha(0.12) })
	FolderLine  = Both(func(p Palette) s.Color { return p.Folder.MixOklab(p.Paper, 0.6) })
	FolderInk   = Both(func(p Palette) s.Color { return p.Folder.MixOklab(p.Ink, 0.64) })
	Scrim       = Both(func(p Palette) s.Color { return p.Scrim })
	Overlay     = Both(func(p Palette) s.Color { return p.Stage.Alpha(0.72) })
	Transparent = s.Transparent
)

// NewTheme は base の色を p に合わせた myGo の配色。
func NewTheme(p Palette, base *ui.Theme) *ui.Theme {
	t := *base
	t.Background = p.Paper
	t.Surface = p.Paper
	t.SurfaceHover = p.Paper.MixOklab(p.Ink, 0.06)
	t.SurfacePressed = p.Paper.MixOklab(p.Ink, 0.1)
	t.Border = p.Line.MixOklab(p.Ink, 0.12)
	t.BorderStrong = p.Line.MixOklab(p.Ink, 0.3)
	t.Text = p.Ink
	t.TextMuted = p.Muted
	t.Accent = p.Accent
	t.AccentHover = p.Accent.MixOklab(p.Paper, 0.12)
	t.AccentPressed = p.Accent.MixOklab(p.Paper, 0.2)
	t.AccentText = p.Paper
	t.Danger = p.Danger
	t.Warning = p.Folder
	t.Success = p.Ok
	t.Selection = s.Oklch(0.62, 0.12, 255).Alpha(0.4)
	t.Focus = p.Accent
	t.Radius = RMd
	t.FontSize = FsBody
	t.Font = Font
	return &t
}

var (
	LightTheme = NewTheme(Light, ui.LightTheme())
	DarkTheme  = NewTheme(Dark, ui.DarkTheme())
)

var hues = []float32{235, 60, 150, 300, 20, 190, 95, 340}

// Hue は id から決まる印の色相。並び順が変わっても、どのアプリでも同じになる。
func Hue(id string) float32 {
	h := fnv.New32a()
	h.Write([]byte(id))
	return hues[h.Sum32()%uint32(len(hues))]
}

// LibColor はライブラリの印の色。
func LibColor(id string) s.Color {
	hue := Hue(id)
	return s.LightDark(s.Oklch(0.56, 0.1, hue), s.Oklch(0.7, 0.1, hue))
}
