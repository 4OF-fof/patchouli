package main

import (
	"slices"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown/parser"

	"github.com/4OF-fof/patchouli/sdk/md"
)

// noteHost はノートを出している画面。埋め込みの項目を引く所・開く先・再生しているものを持つ。
type noteHost struct {
	a    *App
	vs   *viewerState
	lib  string
	item func(id string) *Item
	open func(dest string)
	// plays は再生を始めたもの。埋め込みの部品は画面の外に出ると消えるので、再生はここで持つ
	plays  *ui.Signal[[]notePlay]
	closed bool
}

type notePlay struct {
	it *Item
	pl *player
}

func (a *App) newNoteHost(lib string, vs *viewerState, item func(id string) *Item, open func(dest string)) *noteHost {
	a.forgetLost()
	return &noteHost{a: a, vs: vs, lib: lib, item: item, open: open, plays: ui.NewSignalFunc[[]notePlay](nil, slices.Equal)}
}

// sounds は再生しているものを進める。ノートの紙の中に置き、ノートを閉じると再生も終わる。
func (h *noteHost) sounds() {
	ui.OnCleanup(func() { h.closed = true })
	ui.For(h.plays.Get, func(p notePlay) string { return p.it.ID }, func(p notePlay) {
		p.pl.follow()
		ui.OnCleanup(p.pl.p.Close)
		ui.Watch(p.pl.p.Err, func(err, _ error) {
			if err != nil {
				h.a.fail("再生に失敗しました", err)
				h.plays.Set(slices.DeleteFunc(slices.Clone(h.plays.Peek()), func(o notePlay) bool { return o == p }))
			}
		})
		soundOnly(p.pl.p)
	})
}

// playing は it を再生しているもの。まだ再生していなければ nil。
func (h *noteHost) playing(it *Item) *player {
	for _, p := range h.plays.Get() {
		if p.it == it {
			return p.pl
		}
	}
	return nil
}

func (h *noteHost) toggle(it *Item) {
	if pl := ui.Untrack(func() *player { return h.playing(it) }); pl != nil {
		pl.toggle()
		return
	}
	v, err := h.a.openMedia(it)
	if err != nil {
		h.a.fail("再生に失敗しました", err)
		return
	}
	pl := h.a.newPlayer(v)
	pl.open = func() (*ui.VideoPlayer, error) { return h.a.openMedia(it) }
	h.plays.Set(append(slices.Clone(h.plays.Peek()), notePlay{it, pl}))
}

// medium は動画か音声の埋め込み。下に名前を添える。クリックしたあとは再生のキーを受ける。pressed は再生の操作のほかを押したとき。
func (h *noteHost) medium(it *Item, dest string, pressed func(ui.PointerEvent), body func(at func() *player, press func())) {
	at := func() *player { return h.playing(it) }
	var el ui.Element
	el = ui.Column().Style(s.Width(s.Fill), s.Gap(6)).Focusable().FocusRing(false).OnKey(func(ev ui.KeyEvent) bool {
		return ui.Untrack(at).key(ev)
	}).OnPointer(pressed)
	// 画面の外に出て消えたあとはフォーカスの行き先がなくなるので、ビューアに返す。消えるときにはもう外れているので、覚えておく
	focused := false
	ui.Watch(el.FocusWithin, func(in, _ bool) { focused = in })
	ui.OnCleanup(func() {
		if focused {
			h.a.post(func() {
				if !h.closed && h.vs.home.Valid() {
					h.vs.home.Focus()
				}
			})
		}
	})
	el.Children(func() {
		body(at, func() {
			if h.vs.ctx.Modifiers()&ui.Cmd != 0 {
				h.open(dest)
				return
			}
			h.toggle(it)
			el.Focus(ui.FocusOptions{PreventScroll: true})
		})
		ui.Row().Style(rowC, s.Gap(6), s.FontSize(fsMeta), s.TextColor(cMuted)).Children(func() {
			ui.Icon(func() *ui.SVG { return kindIcon(kindOf(it.Data.Get())) }).Style(s.FontSize(13))
			ui.Text(func() string { return titleOf(it.Data.Get()) }).Style(oneLine, s.MinWidth(0), s.TextColor(cInk))
			ui.Text(func() string { return formatLabel(it.Data.Get()) }).Style(s.NoShrink(true))
		})
	})
}

// video は本文の中で再生する動画。操作は映像の下の端に重ね、再生中はカーソルを合わせたときだけ出す。
func (h *noteHost) video(it *Item, dest string, pressed func(ui.PointerEvent)) {
	a := h.a
	h.medium(it, dest, pressed, func(at func() *player, press func()) {
		over := ui.NewSignal(false)
		box := ui.Box().Style(s.Width(s.Fill), s.Radius(rMd), s.Overflow(s.Clip), s.Background(cCard), s.Dynamic(func() s.Attr {
			return s.AspectRatio(h.videoRatio(it))
		})).OnHover(over.Set)
		box.Children(func() {
			ui.Box().Style(absFill).Children(func() { a.thumbPic(it, noteWide, nil, false, func() { a.tile(it) }) })
			ui.DynamicOn(at, func(pl *player) {
				if pl == nil {
					ui.Box().Style(absFill, center, s.Cursor(s.CursorPointer)).Label("再生").OnClick(press).Children(func() {
						ui.Box().Style(playKnob, s.Width(48), s.Height(48), s.Radius(24), s.FontSize(20)).PassThrough(true).Children(func() { ui.Icon(icPlay) })
					})
					return
				}
				ui.Video(pl.p).Fit(ui.Contain).Style(absFill).OnClick(press)
				waitMark(pl.loading)
				ui.Row().Style(floatPlayer, rowC, s.Gap(10), s.Position(s.Absolute), s.Left(8), s.Right(8), s.Bottom(8),
					ui.Animate(&ui.Transition{Animation: fadeQuick, Opacity: true}), s.Dynamic(func() s.Attr {
						if pl.p.IsPlaying() && !over.Get() {
							return s.Opacity(0)
						}
						return s.Opacity(1)
					})).Children(func() {
					playButton(pl.p.IsPlaying, pl.toggle, 30)
					// 映像の枠で切り抜くので、上にはみ出さない高さまでにする
					pl.seekLine(h.vs.hold, func() float32 { return min(hPeek, box.Size().Get().Height-100) })
					a.volumeControl(h.vs.hold)
				})
			})
		})
	})
}

// videoRatio は動画の縦横比。読めるまでは項目の大きさを使い、それもなければ 16:9 とする。
func (h *noteHost) videoRatio(it *Item) float32 {
	if pl := h.playing(it); pl != nil && pl.p.Ready() {
		if w, hh := pl.p.Size(); w > 0 && hh > 0 {
			return float32(w) / float32(hh)
		}
	}
	if d := it.Data.Get(); d.Width > 0 && d.Height > 0 {
		return float32(d.Width) / float32(d.Height)
	}
	return 16.0 / 9
}

// audio は 1 行にした音声。
func (h *noteHost) audio(it *Item, dest string, pressed func(ui.PointerEvent)) {
	a := h.a
	wave := a.waveOf(it)
	h.medium(it, dest, pressed, func(at func() *player, press func()) {
		ui.Row().Style(rowC, s.Gap(12), s.Width(s.Fill), s.Height(50), s.Padding(0, 12, 0, 8), s.Radius(rMd), s.BorderWidth(1), s.BorderColor(cLine),
			s.Background(cSide)).Children(func() {
			ui.Show(func() bool { d := it.Data.Get(); return d.Thumb != "" && !d.WaveThumb }, func() {
				ui.Box().Style(s.Width(34), s.Height(34), s.NoShrink(true), s.Radius(rSm), s.Overflow(s.Clip)).Children(func() {
					a.thumbPic(it, 34, nil, false, func() {})
				})
			})
			playButton(func() bool { pl := at(); return pl != nil && pl.p.IsPlaying() }, press, 30)
			ui.DynamicOn(at, func(pl *player) {
				look := s.Of(s.Grow(1), s.MinWidth(60), s.Height(34))
				if pl == nil {
					drawWave(ui.Box().Style(look, s.Cursor(s.CursorPointer)).OnClick(press), wave, 3, 1, func() float64 { return 0 })
				} else {
					pl.wave(wave, 3, 1).Style(look)
				}
			})
			ui.Text(func() string {
				if pl := at(); pl != nil {
					return pl.time()
				}
				return clock(0)
			}).Style(crumbText, s.NoShrink(true))
			a.volumeControl(h.vs.hold)
		})
	})
}

// block は埋め込みだけの段落を、編集しているときと同じ形で出す。
func (h *noteHost) block(doc *parser.Document, i int) bool {
	if doc.Block(i).Kind != parser.Paragraph {
		return false
	}
	var pics []md.Pic
	in := doc.Inlines(i)
	for j := 0; j < len(in); j = in[j].Next {
		switch n := in[j]; n.Kind {
		case parser.Image:
			pics = append(pics, md.Pic{Dest: n.Dest, Alt: parser.PlainText(in[j+1 : n.Next])})
		case parser.SoftBreak, parser.LineBreak:
		default:
			return false
		}
	}
	if len(pics) == 0 {
		return false
	}
	h.embeds(pics, doc.Block(i).Parent == 0, nil)
	return true
}
