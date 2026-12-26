package main

import (
	"cmp"
	"math"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

const (
	// wPeek と hPeek は再生位置のプレビューの映像を収める大きさ
	wPeek = 208
	hPeek = 156
	// peekOff は今の位置とこれより離れた映像をプレビューに出さない秒数
	peekOff = 0.5
	// sliderKnob は ui.Slider のつまみの幅。つまみの中心は、両端からこの半分だけ内側を動く
	sliderKnob = 20
	// waitDelay は読み込み中の印を出すまでの時間。すぐに終わる読み込みで点滅させない
	waitDelay = 200 * time.Millisecond
)

var peekBox = s.Of(s.Position(s.Absolute), s.Bottom(36), s.Align(s.Center), s.Gap(4), s.Padding(4), s.Radius(rMd),
	s.BorderWidth(1), s.BorderColor(cLineStrong), s.Background(cPaper), s.FontSize(fsMeta), s.TextColor(cInk), fadeSwap)

// waitMark は wait のあいだ、親の中央に読み込み中の印を重ねる。
func waitMark(wait func() bool) {
	late := ui.NewSignal(false)
	c, stop := ui.Current(), func() {}
	ui.Watch(wait, func(on, _ bool) {
		stop()
		stop = func() {}
		if on {
			stop = c.After(waitDelay, func() { late.Set(true) })
		} else {
			late.Set(false)
		}
	})
	ui.OnCleanup(func() { stop() })
	ui.Show(late.Get, func() {
		ui.Box().Style(absFill, center, fadeSwap).PassThrough(true).Children(func() {
			ui.Box().Style(center, s.Width(48), s.Height(48), s.Radius(24), s.Background(cOverlay)).Children(func() {
				ui.Spinner().Label("読み込み中").Style(s.Width(24), s.Height(24), s.TextColor(cInk))
			})
		})
	})
}

// still は再生位置のプレビューに出す映像。再生している映像を動かさないよう、同じファイルを別に開き、止めたまま送る。
// ui/video の Reader はファイルの場所しか受けず、コアが復号して渡す秘匿ライブラリの動画を読めない。
type still struct {
	ctx  *ui.Context
	open func() (*ui.VideoPlayer, error)
	p    *ui.Signal[*ui.VideoPlayer]
	// shown は出ている映像の位置（秒）。まだなければ負
	shown  *ui.Signal[float64]
	failed *ui.Signal[bool]
	// at は出したい位置、sent は最後に送った位置（秒）
	at, sent float64
	ready    bool
	// busy は送った位置の映像が届くのを待っているか。届く前に送り直すと、動かしているあいだ何も届かなくなる
	busy bool
	rest func()
}

func newStill(open func() (*ui.VideoPlayer, error)) *still {
	st := &still{ctx: ui.Current(), open: open, p: ui.NewSignal[*ui.VideoPlayer](nil), shown: ui.NewSignal(-1.0), failed: ui.NewSignal(false),
		sent: -1, rest: func() {}}
	ui.Watch(func() bool { p := st.p.Get(); return p != nil && p.Ready() }, func(ready, _ bool) {
		st.ready = ready
		st.send()
	})
	ui.Watch(func() bool { p := st.p.Get(); return p != nil && p.Err() != nil }, func(bad, _ bool) {
		if bad {
			st.failed.Set(true)
		}
	})
	ui.OnCleanup(func() {
		st.rest()
		if p := st.p.Peek(); p != nil {
			p.Close()
		}
	})
	return st
}

// to は at 秒の映像を出す。はじめに呼ばれたときにファイルを開く。
func (st *still) to(at float64) {
	st.at = at
	if st.p.Peek() == nil && !st.failed.Peek() {
		p, err := st.open()
		if err != nil {
			st.failed.Set(true)
			return
		}
		p.SetMuted(true).Pause()
		st.p.Set(p)
	}
	st.send()
}

func (st *still) send() {
	if !st.ready || st.busy || st.at == st.sent {
		return
	}
	st.sent, st.busy = st.at, true
	st.p.Peek().Seek(time.Duration(st.at * float64(time.Second)))
	const frame = 16 * time.Millisecond
	begun, settled := time.Now(), 0
	var wait func()
	wait = func() {
		switch {
		case !seeking(st.p.Peek()):
			settled++
		case st.at != st.sent && time.Since(begun) > 3*time.Second:
			st.busy = false
			st.send()
			return
		default:
			settled = 0
		}
		// 用意ができた映像は、次のコマで画面に移る
		if settled < 3 {
			st.rest = st.ctx.After(frame, wait)
			return
		}
		st.busy = false
		st.shown.Set(st.sent)
		st.send()
	}
	st.rest = st.ctx.After(frame, wait)
}

// hide はプレビューを隠したとき。隠しているあいだは映像が移らないので、待つのをやめて次に送り直す。
func (st *still) hide() {
	st.rest()
	if st.busy {
		st.busy, st.sent = false, -1
		st.shown.Set(-1)
	}
}

// seekLine は動画の今の位置・スライダー・長さ。スライダーにカーソルを合わせると、その位置の映像と時刻を上に出す。
// hold はスライダーをつかんだときと離したとき、most はプレビューの映像の高さの上限。
func (pl *player) seekLine(hold func(bool), most func() float32) {
	ui.Text(pl.now).Style(crumbText, s.NoShrink(true))
	over, held, cursor := ui.NewSignal(false), ui.NewSignal(false), ui.NewSignal(float32(0))
	line := ui.Box().Style(s.Grow(1), s.MinWidth(0)).OnHover(over.Set).OnPointerMove(func(x, _ float32) { cursor.Set(x) })
	line.Children(func() {
		// 長さのほかの状態が変わったときに作り直すと、つかんでいる手が離れる
		ui.DynamicOn(pl.length, func(length float64) {
			ui.OnCleanup(func() {
				if held.Peek() {
					held.Set(false)
					hold(false)
				}
			})
			// つかんでいるあいだは OnPointerMove が届かない
			ui.Slider(pl.seek, 0, length).Label("再生位置").Style(s.Width(s.Fill), s.MinWidth(0)).
				OnPress(func(down bool) {
					held.Set(down)
					hold(down)
				}).OnPointer(func(ev ui.PointerEvent) { cursor.Set(ev.X) }).OnKey(pl.key)
		})
		width := func() float32 { return line.Size().Get().Width }
		knob := func() float32 { return min(max(cursor.Get(), sliderKnob/2), max(width()-sliderKnob/2, sliderKnob/2)) }
		spot := func() float64 {
			return float64((knob()-sliderKnob/2)/max(width()-sliderKnob, 1)) * pl.length()
		}
		st := newStill(pl.open)
		on := func() bool { return (over.Get() || held.Get()) && pl.p.Duration() > 0 }
		ui.Show(on, func() {
			ui.Watch(spot, func(at, _ float64) { st.to(at) })
			ui.OnCleanup(st.hide)
			fits := func() bool { return st.shown.Get() >= 0 && math.Abs(st.shown.Get()-spot()) <= peekOff }
			size := func() ui.Size {
				_, _, w, h := fitIn(ui.Size{Width: wPeek, Height: max(most(), 1)}, cmp.Or(shapeOf(pl.p.Size()), 16.0/9))
				return ui.Size{Width: w, Height: h}
			}
			seen := func() bool { return !st.failed.Get() && most() >= 40 }
			ui.Column().Style(peekBox, s.Dynamic(func() s.Attr {
				w := float32(64)
				if seen() {
					w = max(w, size().Width+10)
				}
				return s.Of(s.Width(w), s.Left(knob()-w/2))
			})).PassThrough(true).Children(func() {
				ui.Show(seen, func() {
					ui.Box().Style(s.Background(cStage), s.Dynamic(func() s.Attr {
						sz := size()
						return s.Of(s.Width(sz.Width), s.Height(sz.Height))
					})).Children(func() {
						ui.DynamicOn(st.p.Get, func(p *ui.VideoPlayer) {
							if p != nil {
								ui.Video(p).Fit(ui.Contain).Style(absFill, s.When(func() bool { return !fits() }, s.Opacity(0)))
							}
						})
						waitMark(func() bool { return !fits() })
					})
				})
				ui.Text(func() string { return clock(time.Duration(spot() * float64(time.Second))) })
			})
		})
	})
	ui.Text(func() string { return clock(pl.p.Duration()) }).Style(crumbText, s.NoShrink(true))
}
