package main

import (
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// hoverDelay はカーソルを合わせてから再生を始めるまでの時間。一覧をカーソルが横切っただけでは開かない。
const hoverDelay = 200 * time.Millisecond

var (
	hoverTrack = s.Of(s.Position(s.Absolute), s.Left(0), s.Right(0), s.Bottom(0), s.Height(3), s.Background(s.RGBA(255, 255, 255, 0.28)))
	hoverDone  = s.Of(s.Height(s.Fill), s.Background(s.RGB(255, 255, 255)))
)

// hoverPlay は動画のカードにカーソルを合わせている間、音を出さずにくり返し再生する。映像が届くまでは下のサムネイルが見える。
func (a *App) hoverPlay(it *Item, hovered *ui.Signal[bool]) {
	player := ui.NewSignal[*ui.VideoPlayer](nil)
	wait := func() {}
	ui.Watch(hovered.Get, func(in, _ bool) {
		wait()
		if !in {
			player.Set(nil)
			return
		}
		wait = a.ctx.After(hoverDelay, func() {
			if kindOf(it.Data.Peek()) != KindVideo {
				return
			}
			if p, err := a.openMedia(it); err == nil {
				p.SetMuted(true).SetLoop(true)
				player.Set(p)
			}
		})
	})
	ui.OnCleanup(func() { wait() })
	ui.DynamicOn(player.Get, func(p *ui.VideoPlayer) {
		if p == nil {
			return
		}
		ui.OnCleanup(p.Close)
		fit := ui.Cover
		if it.Data.Peek().Fit == "contain" {
			fit = ui.Contain
		}
		ui.Video(p).Fit(fit).Style(absFill).PassThrough(true)
		ui.Show(p.Ready, func() {
			ui.Box().Style(hoverTrack, picIn).PassThrough(true).Children(func() {
				ui.Box().Style(hoverDone, s.Dynamic(func() s.Attr {
					d := p.Duration()
					if d <= 0 {
						return s.Width(0)
					}
					return s.Width(s.Percent(float32(min(p.Position().Seconds()/d.Seconds(), 1) * 100)))
				}))
			})
		})
	})
}
