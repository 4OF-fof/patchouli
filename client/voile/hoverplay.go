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

// hoverPlay は動画と GIF のカードにカーソルを合わせている間、音を出さずにくり返し再生する。映像が届くまでは下のサムネイルが見える。
// 返した関数は再生した位置の線を出す。名前の帯に隠れないよう、帯のあとに呼ぶ。
func (a *App) hoverPlay(it *Item, hovered *ui.Signal[bool]) (track func()) {
	player := ui.NewSignal[*ui.VideoPlayer](nil)
	stop := func() {}
	ui.Watch(hovered.Get, func(in, _ bool) {
		stop()
		if !in {
			player.Set(nil)
			return
		}
		stop = a.ctx.After(hoverDelay, func() {
			switch d := it.Data.Peek(); {
			case kindOf(d) == KindVideo:
				if p, err := a.openMedia(it); err == nil {
					player.Set(p.SetMuted(true).SetLoop(true))
				}
			case isGIF(d):
				if src := a.fileSource(it, d); src != "" {
					stop = a.openGIF(src, player.Set)
				}
			}
		})
	})
	ui.OnCleanup(func() { stop() })
	ui.DynamicOn(player.Get, func(p *ui.VideoPlayer) {
		if p == nil {
			return
		}
		ui.OnCleanup(p.Close)
		d := it.Data.Peek()
		v := ui.Video(p).Fit(cardFit(d)).Style(absFill).PassThrough(true)
		if isGIF(d) {
			v.Style(gifGround)
		}
	})
	return func() {
		ui.DynamicOn(player.Get, func(p *ui.VideoPlayer) {
			if p != nil {
				ui.Show(p.Ready, func() { hoverLine(p) })
			}
		})
	}
}

func hoverLine(p *ui.VideoPlayer) {
	ui.Box().Style(hoverTrack, picIn).PassThrough(true).Children(func() {
		ui.Box().Style(hoverDone, s.Dynamic(func() s.Attr {
			d := p.Duration()
			if d <= 0 {
				return s.Width(0)
			}
			return s.Width(s.Percent(float32(min(p.Position().Seconds()/d.Seconds(), 1) * 100)))
		}))
	})
}
