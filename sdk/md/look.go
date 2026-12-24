// Package md は Markdown を、読んだときの形のまま書き直せるエディタと、同じ見た目で読む表示。数式と mermaid の図も描く。
// 見た目は Look で、項目へのリンクや埋め込みのようにアプリごとに違うものは Options で受け取る。
package md

import (
	"math"
	"strings"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/editor"
)

// Look は使うアプリの見た目。
type Look struct {
	Paper, Side, Card, Ink, Ink2, Ink3, Muted, Line, Accent, AccentSoft, Hover, Danger s.Color
	// Light と Dark は図と数式の配色。SVG が明るさに合わせて選ぶ
	Light, Dark FigureColors
	// Text は本文、Mono はコード、Headings は見出しの文字
	Text, Mono editor.Font
	Headings   [6]editor.Font
	// Leading は本文の行の高さの、文字の大きさに対する割合
	Leading float32
	// Small は候補と知らせの文字の大きさで、Tiny はその横に添える文字の大きさ
	Small, Tiny float32
	// RadiusSm は文の中のコード、RadiusMd はコードブロックの角の丸み
	RadiusSm, RadiusMd float32
	// Check はチェックリストの印、Menu は候補の一覧、Row はその行、Bar は書式のバー、Button はその中のボタン。On の付くものは、選んでいるときに足す
	Check, CheckOn, Menu, Row, RowOn, Bar, Button, ButtonOn s.Attr
}

// FigureColors は図の色。
type FigureColors struct {
	Paper, Ink, Muted, Line, Side, Card, Border, Accent s.Color
}

// Set は 1 つのアプリで使う見た目と、描いた数式と図。
type Set struct {
	look *Look
	figs *figures
	// mathStyle と diagramStyle は SVG に足すスタイル
	mathStyle, diagramStyle string
}

// New は look で描く Set を作る。post は渡した関数を画面のスレッドで動かす。
func New(look *Look, post func(func())) *Set {
	t := &Set{look: look}
	t.styles()
	t.figs = newFigures(post, t.draw)
	return t
}

var spaceWidths = map[editor.Font]float32{}

// spaces は font で width に近い幅になる空白。字下げを空白にしておくと、折り返した行も同じ所から始まる。
func (l *Look) spaces(font editor.Font, width float32) string {
	if font.Family == "" {
		font.Family = l.Text.Family
	}
	w, ok := spaceWidths[font]
	if !ok {
		at := s.Of(s.Font(font.Family), s.FontSize(font.Size))
		if font.Weight != 0 {
			at = s.Of(at, s.FontWeight(font.Weight))
		}
		w = ui.ShapeText("n n", at, 0).Width - ui.ShapeText("nn", at, 0).Width
		spaceWidths[font] = w
	}
	if w <= 0 {
		return " "
	}
	return strings.Repeat(" ", max(1, int(math.Round(float64(width/w)))))
}

func abs32(v float32) float32 { return float32(math.Abs(float64(v))) }
