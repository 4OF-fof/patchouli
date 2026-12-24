package main

import (
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/egoist/mygo"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

const (
	// zoomStep はボタンとキーで 1 回に変わる倍率
	zoomStep = 1.25
	zoomMax  = 16
	hFloat   = 36
	// idleAfter は全画面でカーソルを止めてから、重ねている操作を隠すまでの時間
	idleAfter = 2 * time.Second
)

var (
	floatLine = s.Of(s.Position(s.Absolute), s.Left(0), s.Right(0), center)
	floatBar  = s.Of(rowC, s.Height(hFloat), s.Padding(0, 4), s.Gap(2), s.Radius(rLg), s.Background(cOverlay), s.TextColor(cInk),
		s.FontSize(fsMeta), ui.Animate(&ui.Transition{Animation: fadeQuick, Opacity: true}))
	floatSep = s.Of(s.Width(1), s.Height(16), s.Margin(0, 4), s.Background(cFaint), s.NoShrink(true))
	// hoverIn はカーソルが項目の置き場所にある間だけ出す
	hoverIn = s.Of(s.Opacity(0), s.GroupHover(s.Opacity(1)))
)

// zoomAt は画像の拡大。k は元の画像の 1 画素を画面の 1 単位で出すときを 1 とする倍率で、0 なら全体を収める。
// x と y は画像の左上で、項目の置き場所の余白の内側から測る。ease は枠をなめらかに動かすか。
type zoomAt struct {
	k, x, y float32
	ease    bool
}

// zoom は出している画像の拡大・縮小。
type zoom struct {
	vs *viewerState
	// fit は全体が収まる枠、size は元の画像の大きさ。まだわからなければ 0
	fit  func() ui.Rect
	size func() ui.Size
	at   *ui.Signal[zoomAt]
	held *ui.Signal[bool]
}

func newZoom(vs *viewerState, fit func() ui.Rect, size func() ui.Size) *zoom {
	return &zoom{vs: vs, fit: fit, size: size, at: ui.NewSignal(zoomAt{}), held: ui.NewSignal(false)}
}

func (z *zoom) zoomed() bool { return z.at.Get().k > 0 }
func (z *zoom) eased() bool  { return z.at.Get().ease }

// frame は画像の枠。等倍でぼやけないよう、左上を画面の画素に合わせる。
func (z *zoom) frame() ui.Rect {
	at, n := z.at.Get(), z.size()
	if at.k == 0 || n.Width == 0 {
		return z.fit()
	}
	area, px := z.vs.area(), z.vs.ctx.Scale().Get()
	snap := func(v float32) float32 { return float32(math.Round(float64(v*px))) / px }
	w, h := n.Width*at.k, n.Height*at.k
	return ui.Rect{X: snap(panned(at.x, w, area.Width)), Y: snap(panned(at.y, h, area.Height)), W: w, H: h}
}

// panned は長さ size のものを room の中に置く位置。収まるなら中央に、はみ出すなら端に隙間が空かないように置く。
func panned(at, size, room float32) float32 {
	if size <= room {
		return (room - size) / 2
	}
	return min(0, max(room-size, at))
}

func (z *zoom) scale() float32 {
	if n := z.size(); n.Width > 0 {
		return z.frame().W / n.Width
	}
	return 0
}

// wide は画像が置き場所からはみ出していて、ドラッグで動かせるか。
func (z *zoom) wide() bool {
	r, area := z.frame(), z.vs.area()
	return z.zoomed() && (r.W > area.Width+0.5 || r.H > area.Height+0.5)
}

// to は点 x, y を動かさずに倍率を k にする。全体が収まる倍率をまたぐときはそこで止め、置き場所の大きさが変わっても収まり続けるようにする。
func (z *zoom) to(k, x, y float32, ease bool) {
	now, fit, n := ui.Untrack(z.frame), ui.Untrack(z.fit), ui.Untrack(z.size)
	if n.Width == 0 || now.W == 0 {
		return
	}
	was, whole := now.W/n.Width, fit.W/n.Width
	k = min(max(k, min(whole, 1)), max(whole, zoomMax))
	const near = 1e-4
	if math.Abs(float64(k/whole-1)) < near || was > whole*(1+near) && k < whole || was < whole*(1-near) && k > whole {
		z.at.Set(zoomAt{ease: ease})
		return
	}
	r := k / was
	z.at.Set(zoomAt{k: k, x: x - (x-now.X)*r, y: y - (y-now.Y)*r, ease: ease})
}

// center は置き場所の中央を動かさずに倍率を k にする。
func (z *zoom) center(k float32) {
	area := ui.Untrack(z.vs.area)
	z.to(k, area.Width/2, area.Height/2, true)
}

func (z *zoom) by(step float32) { z.center(ui.Untrack(z.scale) * step) }
func (z *zoom) whole()          { z.at.Set(zoomAt{ease: true}) }

// listen は el の上のホイールとピンチで拡大し、はみ出している画像をドラッグで動かす。
func (z *zoom) listen(el ui.Element) {
	inner := func(x, y float32) (float32, float32) {
		pad := ui.Untrack(z.vs.room)
		return x - pad.x, y - pad.top
	}
	el.OnScroll(func(ev ui.ScrollEvent) bool {
		if ev.DY != 0 {
			x, y := inner(ev.X, ev.Y)
			z.to(ui.Untrack(z.scale)*float32(math.Exp(float64(-ev.DY)*0.0015)), x, y, !ev.Precise)
		}
		return true
	})
	el.OnPinch(func(p ui.Pinch) {
		x, y := inner(p.X, p.Y)
		z.to(ui.Untrack(z.scale)*p.Scale, x, y, false)
	})
	var from ui.Point
	el.OnPointer(func(ev ui.PointerEvent) {
		switch ev.Kind {
		case ui.PointerPress:
			if ev.Button == 0 && ui.Untrack(z.wide) {
				r := ui.Untrack(z.frame)
				from = ui.Point{X: ev.X - r.X, Y: ev.Y - r.Y}
				z.held.Set(true)
			}
		case ui.PointerMove:
			if z.held.Peek() {
				z.at.Set(zoomAt{k: z.at.Peek().k, x: ev.X - from.X, y: ev.Y - from.Y})
			}
		case ui.PointerRelease, ui.PointerCancel:
			z.held.Set(false)
		}
	})
	el.Style(s.Dynamic(func() s.Attr {
		switch {
		case z.held.Get():
			return s.Cursor(s.CursorGrabbing)
		case z.wide():
			return s.Cursor(s.CursorGrab)
		}
		return s.Of()
	}))
}

// bar は項目に重ねる、倍率と全画面の操作。
func (z *zoom) bar() {
	ui.Show(func() bool { return z.size().Width > 0 }, func() {
		ui.Row().Style(floatLine, s.Dynamic(func() s.Attr { return s.Bottom(z.vs.room().bottom + 12) })).PassThrough(true).Children(func() {
			tucked(ui.Row().Style(floatBar, z.vs.hover()), z.vs.idle.Get).Children(func() {
				floatButton(icZoomOut, "縮小", "−", func() { z.by(1 / zoomStep) })
				ui.Text(func() string { return fmt.Sprintf("%.0f%%", z.scale()*100) }).
					Style(s.Width(44), s.TextAlign(s.Center), s.NoShrink(true))
				floatButton(icZoomIn, "拡大", "＋", func() { z.by(zoomStep) })
				ui.Box().Style(floatSep)
				ui.Row().Style(rowC, s.Height(28), s.Padding(0, 8), s.Radius(rMd), s.TextColor(cInk), pressFace).Label("全体を表示").Tooltip("全体を表示（0）").OnClick(z.whole).
					Children(func() { ui.Text("全体") })
				z.vs.fullButton()
			})
		})
	})
}

// floatButton は重ねる操作のボタン。key はツールチップに添えるキー。
func floatButton(icon *ui.SVG, label, key string, run func()) ui.Element {
	return ui.Box().Style(iconButton, s.Width(28), s.Height(28)).Label(label).Tooltip(label + "（" + key + "）").OnClick(run).Children(func() { ui.Icon(icon).Style(s.FontSize(16)) })
}

func (w *viewHost) fullButton() {
	label := func() string {
		if w.full.Get() {
			return "全画面を終了"
		}
		return "全画面で表示"
	}
	ui.Box().Style(iconButton, s.Width(28), s.Height(28)).Label(label).Tooltip(func() string { return label() + "（F）" }).OnClick(func() { w.setFull(!w.full.Peek()) }).Children(func() {
		ui.Icon(func() *ui.SVG {
			if w.full.Get() {
				return icFullEnd
			}
			return icFull
		}).Style(s.FontSize(15))
	})
}

// zoomKey は画像を出しているときの拡大のキー。
func (vs *viewerState) zoomKey(ev ui.KeyEvent) bool {
	z := vs.zoom
	if z == nil || ev.Mods&ui.Alt != 0 {
		return false
	}
	switch {
	case ev.Key == ui.KeyEqual || ev.Code == ui.CodeNumpadAdd:
		z.by(zoomStep)
	case ev.Key == ui.KeyMinus:
		z.by(1 / zoomStep)
	case ev.Key == ui.Key0:
		z.whole()
	case ev.Key == ui.Key1:
		z.center(1)
	default:
		return false
	}
	return true
}

// setFull はビューアを出しているウィンドウを全画面にするか、元に戻す。
func (w *viewHost) setFull(on bool) {
	if w.full.Peek() == on {
		return
	}
	w.full.Set(on)
	if win := w.window(); win != nil {
		win.SetFullScreen(on)
	}
	w.wake()
}

// fullKey は全画面の切り替え。全画面の間の Esc は、ビューアを閉じる前に全画面を終える。
func (w *viewHost) fullKey(ev ui.KeyEvent) bool {
	switch {
	case ev.Mods != 0:
		return false
	case ev.Key == ui.KeyF:
		w.setFull(!w.full.Peek())
	case ev.Key == ui.KeyEscape && w.full.Peek():
		w.setFull(false)
	default:
		return false
	}
	return true
}

// bare は全画面で、項目だけを画面いっぱいに出しているか。上の帯と右の列と余白をなくす。
// ノート・ページ・アーカイブは閉じる操作と見出しが要るので、全画面でも上の帯を残す。
// ただし YouTube のプレーヤーと、中の動画などを自分で全画面にしたページは、ページだけを出す。
func (vs *viewerState) bare() bool {
	if !vs.full.Get() || vs.current == nil {
		return false
	}
	if p := vs.web.Get(); p != nil && (p.tube || vs.byPage.Get()) {
		return true
	}
	it := vs.current()
	if it == nil {
		return false
	}
	switch kindOf(it.Data.Get()) {
	case KindImage, KindVideo, KindAudio:
		return true
	}
	return false
}

// room は項目の置き場所の余白。
func (vs *viewerState) room() stagePad {
	if vs.bare() {
		return stagePad{}
	}
	return vs.pad
}

// shown は出している項目。アーカイブの中のファイルを開いていればそのファイル。
func (vs *viewerState) shown() *Item {
	if ar := vs.arc.Get(); ar != nil {
		return ar.at.Get().open
	}
	return vs.current()
}

// ground は項目の後ろの地。ノートでは本文の地をウィンドウいっぱいに広げる。
func (vs *viewerState) ground() s.Color {
	if it := vs.shown(); it != nil && kindOf(it.Data.Get()) == KindNote {
		return cPaper
	}
	return cStage
}

// area は余白を除いた項目の置き場所の大きさ。
func (vs *viewerState) area() ui.Size {
	st, pad := vs.stage.Get(), vs.room()
	return ui.Size{Width: max(st.Width-2*pad.x, 0), Height: max(st.Height-pad.top-pad.bottom, 0)}
}

// wake は全画面で隠した操作を出し、カーソルが止まったらまた隠す。
func (w *viewHost) wake() {
	w.idle.Set(false)
	w.sleep()
	w.sleep = func() {}
	if w.full.Peek() && w.ctx != nil {
		w.sleep = w.ctx.After(idleAfter, func() {
			if !w.grip && w.full.Peek() {
				w.idle.Set(true)
			}
		})
	}
}

// moved はカーソルが x, y に動いたとき。Windows は動いていなくても知らせてくることがあるので、同じ位置なら何もしない。
func (w *viewHost) moved(x, y float32) {
	at := ui.Point{X: x, Y: y}
	if !w.full.Peek() || at == w.last {
		return
	}
	w.last, w.grip = at, false
	w.wake()
}

// hold はスライダーをつかんでいる間、操作を隠さない。つかんでいる間はカーソルの動きが moved に届かない。
func (w *viewHost) hold(down bool) {
	w.grip = down
	w.wake()
}

// tucked は hidden の間、見えない el を押せないようにする。入力を止めるとフォーカスも外れてキーが効かなくなるので、クリックではフォーカスを移さず、Tab で中にいる間は止めない。
func tucked(el ui.Element, hidden func() bool) ui.Element {
	return el.KeepFocus().IgnoreInput(func() bool { return hidden() && !el.FocusWithin() })
}

// hover は項目に重ねる操作の出し方。カーソルが項目の上にある間だけ出し、全画面ではカーソルが止まったら隠す。
func (w *viewHost) hover() s.Attr {
	return s.Dynamic(func() s.Attr {
		if w.idle.Get() {
			return s.Opacity(0)
		}
		return hoverIn
	})
}

// zoomSide は拡大した画像を読む大きさ。拡大するたびに読み直さないよう、2 倍ごとにまとめる。
// SVG は読む大きさに広げて描くので、4096 までにする。
func zoomSide(c *ui.Context, side float32, ext string) int {
	most := 8192
	if strings.EqualFold(ext, "svg") {
		most = 4096
	}
	px, out := float64(side*c.Scale().Get()), 1024
	for float64(out) < px && out < most {
		out *= 2
	}
	return out
}

// followFull は Voile の外から全画面を切り替えられたときに、ビューアの状態を合わせる。ビューアを出している間に外から全画面にするのは、中のページだけ。
func followFull(win *mygo.Window, w *viewHost) {
	set := func(on bool) func() {
		return func() {
			w.byPage.Set(on && !w.full.Peek())
			w.full.Set(on)
			w.wake()
		}
	}
	win.OnEnterFullScreen(set(true))
	win.OnLeaveFullScreen(set(false))
}
