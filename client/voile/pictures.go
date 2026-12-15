package main

import (
	"math"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// pictures は同じ枠に届いた順の画像を重ねて出す。前の画像を敷いたまま次を上に出し、出し終えたら下を外す。
// 前の画像を消しながら出すと、途中で両方が透けて全体が暗くなる。
type pictures struct {
	ctx    *ui.Context
	layers *ui.Signal[[]picture]
	n      int
}

type picture struct {
	n   int
	bmp *ui.Bitmap
}

func newPictures(ctx *ui.Context, first *ui.Bitmap) *pictures {
	p := &pictures{ctx: ctx}
	var layers []picture
	if first != nil {
		layers = []picture{{bmp: first}}
	}
	p.layers = ui.NewSignalFunc(layers, nil)
	return p
}

func (p *pictures) shown() bool { return len(p.layers.Get()) > 0 }

// shape はいちばん上の画像の縦横比。まだなければ 0。
func (p *pictures) shape() float32 {
	if l := p.layers.Get(); len(l) > 0 {
		return shapeOf(l[len(l)-1].bmp.Size())
	}
	return 0
}

func (p *pictures) last() *ui.Bitmap {
	if l := p.layers.Peek(); len(l) > 0 {
		return l[len(l)-1].bmp
	}
	return nil
}

func (p *pictures) add(b *ui.Bitmap) {
	if b == nil || b == p.last() {
		return
	}
	p.n++
	top := p.n
	p.layers.Set(append(append([]picture{}, p.layers.Peek()...), picture{n: top, bmp: b}))
	p.ctx.After(fadeQuick.Duration+40*time.Millisecond, func() {
		if l := p.layers.Peek(); len(l) > 1 && l[len(l)-1].n == top {
			p.layers.Set(l[len(l)-1:])
		}
	})
}

// sharper は b が今の画像より細かいときだけ出す。
func (p *pictures) sharper(b *ui.Bitmap) {
	if b == nil {
		return
	}
	if l := p.last(); l != nil && longSide(b) <= longSide(l) {
		return
	}
	p.add(b)
}

func (p *pictures) view(fit func(*ui.Bitmap) ui.Fit) {
	ui.For(p.layers.Get, func(l picture) int { return l.n }, func(l picture) {
		ui.Image(l.bmp).Fit(fit(l.bmp)).Style(absFill, picIn)
	})
}

func longSide(b *ui.Bitmap) int {
	w, h := b.Size()
	return max(w, h)
}

// thumbSides はサムネイルを読む大きさ。近い大きさをまとめ、カードの高さが少し変わっても読み直さない。
var thumbSides = []int{240, 360, 480, 720}

// thumbSide は長い辺が side（画面の単位）の枠に出すサムネイルの大きさ。
func thumbSide(c *ui.Context, side float32) int {
	px := int(math.Ceil(float64(side * c.Scale().Peek())))
	for _, t := range thumbSides {
		if t >= px {
			return t
		}
	}
	return thumbSides[len(thumbSides)-1]
}

// nearThumb は src の読み込み済みのサムネイルのうち、いちばん細かいもの。enough は px の大きさに足りるか。
func (a *App) nearThumb(src string, px int) (b *ui.Bitmap, enough bool) {
	if src == "" {
		return nil, false
	}
	for i := len(thumbSides) - 1; i >= 0; i-- {
		if b := a.thumbs.Get(src, thumbSides[i]); b != nil {
			return b, thumbSides[i] >= px
		}
	}
	return nil, false
}

// fullSide は長い辺が side の枠に元の画像を出すときに読む大きさ。画面より細かくは読まず、512 ごとにまとめる。
func fullSide(c *ui.Context, side float32) int {
	px := math.Ceil(float64(side*c.Scale().Get())/512) * 512
	return int(max(512, min(px, 4096)))
}

var picIn = s.Of(ui.Animate(&ui.Transition{Animation: fadeQuick, Opacity: true}), s.Enter(s.Opacity(0)))
