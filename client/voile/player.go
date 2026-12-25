package main

import (
	"errors"
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/video"

	"github.com/4OF-fof/patchouli/sdk/go/core"
)

const (
	hTransport = 34
	audioSide  = 240
	// hWave は音声の波形の高さ、wPlayer は操作の帯の幅の上限
	hWave   = 56
	wPlayer = 720
	// leap は ← →、hop は J・L で動かす長さ
	leap = 15 * time.Second
	hop  = 5 * time.Second
	// stallAfter は再生中に位置が進まなくなってから、止まったとみなすまでの時間
	stallAfter = 200 * time.Millisecond
)

// rates は選べる再生速度。
var rates = []float64{0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2}

func rateText(v float64) string { return strconv.FormatFloat(v, 'f', -1, 64) + "×" }

// Playback は動画と音声で共通の音量・消音・再生速度。
type Playback struct {
	Volume float64 `json:"volume"`
	Muted  bool    `json:"muted"`
	Rate   float64 `json:"rate"`
}

var defaultPlayback = Playback{Volume: 1, Rate: 1}

// checked は保存した値が使えなければ既定に戻す。
func (p Playback) checked() Playback {
	if !(p.Volume > 0 && p.Volume <= 1) {
		p.Volume = defaultPlayback.Volume
	}
	if !slices.Contains(rates, p.Rate) {
		p.Rate = defaultPlayback.Rate
	}
	return p
}

// loud は聞こえる音量。
func (p Playback) loud() float64 {
	if p.Muted {
		return 0
	}
	return p.Volume
}

// setPlayback は音量などを変え、操作が止まってから保存する。
func (a *App) setPlayback(change func(p *Playback)) {
	p := a.playback.Peek()
	change(&p)
	a.playback.Set(p)
	a.playbackSave()
	a.playbackSave = a.ctx.After(500*time.Millisecond, a.persist)
}

func (a *App) toggleMuted() { a.setPlayback(func(p *Playback) { p.Muted = !p.Muted }) }

// player は出している動画か音声。
type player struct {
	a *App
	// open は同じファイルを、再生位置のプレビューのためにもう 1 つ開く
	open func() (*ui.VideoPlayer, error)
	p    *ui.VideoPlayer
	seek *ui.Signal[float64]
	loop *ui.Signal[bool]
	// begun は再生が進み始めたか。映像を読めずに音だけが鳴る動画では、映像が出ないまま真になる
	begun *ui.Signal[bool]
	// stalled は再生中なのに読み込みを待って止まっているか。Buffering は位置を送ったあと、再生が進んでいても真のままになることがあるので、位置で見分ける
	stalled *ui.Signal[bool]
}

func (a *App) newPlayer(p *ui.VideoPlayer) *player {
	return &player{a: a, p: p, seek: ui.NewSignal(0.0), loop: ui.NewSignal(false), begun: ui.NewSignal(false), stalled: ui.NewSignal(false)}
}

// follow は共通の音量と速度を合わせ、位置を追う。消音は音量を 0 にして行う。
// SetMuted を使うと、動きを減らす設定の PC で映像が止まる。
func (pl *player) follow() {
	p := pl.p
	ui.Watch(pl.a.playback.Get, func(v, _ Playback) { p.SetVolume(v.loud()).SetRate(v.Rate) })
	ui.Watch(pl.loop.Get, func(on, _ bool) { p.SetLoop(on) })
	ui.Watch(func() float64 { return p.Position().Seconds() }, func(v, _ float64) { pl.seek.Set(v) })
	// 音声では再生中に位置の知らせが来ないので、読みに行く
	c, rest := ui.Current(), func() {}
	var tick func()
	last, since := time.Duration(-1), time.Time{}
	tick = func() {
		at := p.Position()
		if at != last {
			last, since = at, time.Now()
		}
		pl.stalled.Set(time.Since(since) > stallAfter)
		pl.seek.Set(at.Seconds())
		rest = c.After(50*time.Millisecond, tick)
	}
	ui.Watch(p.IsPlaying, func(on, _ bool) {
		rest()
		last = -1
		pl.stalled.Set(false)
		if on {
			rest = c.After(0, tick)
		}
	})
	ui.OnCleanup(func() { rest() })
	ui.Watch(pl.seek.Get, func(v, was float64) {
		if was > 0 && v > was {
			pl.begun.Set(true)
		}
		if math.Abs(v-p.Position().Seconds()) > 0.3 {
			p.Seek(time.Duration(v * float64(time.Second)))
		}
	})
}

// loading は映像が出るのを待っているか。再生の途中で読み込みを待って止まっているあいだも含む。
func (pl *player) loading() bool {
	p := pl.p
	if p.Err() != nil {
		return false
	}
	return !p.Ready() && !pl.begun.Get() || pl.stalled.Get()
}

func (pl *player) toggle() {
	if pl.p.Playing() {
		pl.p.Pause()
	} else {
		pl.p.Play()
	}
}

func (pl *player) now() string { return clock(time.Duration(pl.seek.Get() * float64(time.Second))) }

// time は「今の位置 / 長さ」。
func (pl *player) time() string { return pl.now() + " / " + clock(pl.p.Duration()) }

func (pl *player) length() float64 { return max(pl.p.Duration().Seconds(), 0.001) }

// plays は it が再生のキーを受ける動画か音声か。
func plays(it *Item) bool {
	k := kindOf(it.Data.Get())
	return k == KindVideo || k == KindAudio
}

func (pl *player) skip(d time.Duration) { pl.p.Seek(max(0, pl.p.Position()+d)) }

// key は再生のキー。
func (pl *player) key(ev ui.KeyEvent) bool {
	if pl == nil || ev.Mods != 0 {
		return false
	}
	switch ev.Key {
	case ui.KeySpace:
		pl.toggle()
	case ui.KeyJ:
		pl.skip(-hop)
	case ui.KeyL:
		pl.skip(hop)
	case ui.KeyLeft:
		pl.skip(-leap)
	case ui.KeyRight:
		pl.skip(leap)
	case ui.KeyM:
		pl.a.toggleMuted()
	default:
		return false
	}
	return true
}

// openMedia は動画か音声のファイルを開く。要らなくなったら Close する。
func (a *App) openMedia(it *Item) (*ui.VideoPlayer, error) {
	switch src := a.fileSource(it, it.Data.Peek()); {
	case src == "":
		return nil, errors.New("ファイルの場所を取得できません")
	case strings.HasPrefix(src, "http"):
		return video.OpenURL(src)
	default:
		return video.Open(src)
	}
}

// startAt は読み込めたところで at へ送る。読み込む前に送ると届かないことがある。
func startAt(p *ui.VideoPlayer, at time.Duration) {
	if at <= 0 {
		return
	}
	ui.Watch(func() bool { return p.Duration() > 0 }, func(loaded, _ bool) {
		if loaded && at > 0 {
			p.Seek(at)
			at = 0
		}
	})
}

// playerView は動画と音声。置き場所に着くまではサムネイルだけを飛ばし、着いてからファイルを開いて映像を上に重ねる。
// 全画面の動画は画面いっぱいに出し、操作を上に重ねる。
func (a *App) playerView(it *Item, vs *viewerState) {
	audio := kindOf(it.Data.Peek()) == KindAudio
	over := func() bool { return !audio && vs.bare() }
	hBar := float32(hTransport)
	if audio {
		hBar += hWave + 12
	}
	shown := ui.NewSignal[*player](nil)
	// shape は映像の縦横比。映像が出るまでと音声では 0
	shape := func() float32 {
		if pl := shown.Get(); pl != nil && !audio && pl.p.Ready() {
			return shapeOf(pl.p.Size())
		}
		return 0
	}
	frame := vs.mediaFrame(it, func() float32 {
		if over() {
			return 0
		}
		return hBar + 12
	}, shape)
	if audio {
		full := frame
		frame = func() ui.Rect {
			r := full()
			side := min(audioSide, r.H)
			return ui.Rect{X: r.X + (r.W-side)/2, Y: r.Y + (r.H-side)/2, W: side, H: side}
		}
	}
	failed := ui.NewSignal("")
	landed := ui.NewSignal(false)
	cancel := vs.ctx.After(landing, func() { landed.Set(true) })
	ui.Watch(func() bool { it.Data.Get(); return landed.Get() && it.readable() }, func(ready, _ bool) {
		if !ready {
			return
		}
		p, err := a.openMedia(it)
		if err != nil {
			failed.Set(err.Error())
			return
		}
		if vs == a.main {
			startAt(p, a.hitTime(it.ID))
		}
		pl := a.newPlayer(p)
		pl.open = func() (*ui.VideoPlayer, error) { return a.openMedia(it) }
		shown.Set(pl)
	})
	ui.OnCleanup(func() {
		cancel()
		if pl := shown.Peek(); pl != nil {
			pl.p.Close()
		}
	})
	a.mediaBox(it, vs, frame, nil, func() {
		r := ui.Untrack(frame)
		a.thumbPic(it, max(r.W, r.H), nil, false, func() { a.tile(it) })
		ui.DynamicOn(shown.Get, func(pl *player) {
			switch {
			case pl == nil:
			case audio:
				soundOnly(pl.p)
			default:
				p := pl.p
				// 縦横比の端数の違いで空いた隙間から、下のサムネイルの端が帯のように見えないようにする
				v := ui.Video(p)
				ui.Watch(func() ui.Fit { frame(); return fitFrame(frame, shape()) }, func(f, _ ui.Fit) { v.Fit(f) })
				v.Style(absFill, s.When(p.Ready, s.Background(cStage))).OnClick(pl.toggle)
			}
		})
		if !audio {
			waitMark(func() bool { pl := shown.Get(); return pl != nil && pl.loading() })
		}
	})
	var wave func() []byte
	if audio {
		wave = a.waveOf(it)
	}
	ui.Box().Style(s.Position(s.Absolute), s.Height(hBar), center, s.Dynamic(func() s.Attr {
		pad := vs.room()
		if vs.bare() {
			pad = stagePad{x: 16, bottom: 16}
		}
		return s.Of(s.Left(pad.x), s.Right(pad.x), s.Bottom(pad.bottom))
	})).Children(func() {
		problem := func() string {
			if pl := shown.Get(); pl != nil && pl.p.Err() != nil {
				return pl.p.Err().Error()
			}
			return failed.Get()
		}
		ui.Show(func() bool { return problem() != "" }, func() {
			ui.Text(func() string { return "再生に失敗しました：" + problem() }).Style(stateBody, fadeSwap)
		}, func() {
			ui.DynamicOn(shown.Get, func(pl *player) {
				if pl == nil {
					return
				}
				pl.follow()
				vs.player = pl
				ui.OnCleanup(func() {
					if vs.player == pl {
						vs.player = nil
					}
				})
				ui.Column().Style(s.Width(s.Fill), s.MaxWidth(wPlayer), s.Gap(12), fadeSwap).KeepFocus().Children(func() {
					if audio {
						pl.wave(wave, 5, 2).Style(s.Height(hWave), s.Width(s.Fill))
					}
					bar := ui.Row().Style(rowC, s.Gap(12), s.Width(s.Fill), s.Height(hTransport), s.NoShrink(true))
					if !audio {
						hidden := func() bool { return over() && vs.idle.Get() && pl.p.IsPlaying() }
						tucked(bar, hidden).Style(ui.Animate(&ui.Transition{Animation: fadeQuick, Opacity: true, Colors: true}), s.Dynamic(func() s.Attr {
							switch {
							case !over():
								return s.Of()
							case hidden():
								return s.Of(floatPlayer, s.Opacity(0))
							}
							return floatPlayer
						}))
					}
					bar.Children(func() { pl.transport(vs, audio) })
				})
			})
		})
	})
}

// soundOnly は音声の再生を進める。再生は Video を出している間だけ進むので、見えないものを置く。
func soundOnly(p *ui.VideoPlayer) {
	ui.Video(p).Style(s.Position(s.Absolute), s.Width(1), s.Height(1), s.Opacity(0)).PassThrough(true)
}

// floatPlayer は映像に重ねる操作の帯。
var floatPlayer = s.Of(s.Height(hTransport+12), s.Padding(0, 12), s.Radius(rLg), s.Background(cOverVideo))

// transport は再生の操作。音声の位置は波形で動かすので、スライダーは動画だけに出す。
func (pl *player) transport(vs *viewerState, audio bool) {
	p := pl.p
	playButton(p.IsPlaying, pl.toggle, 34)
	if audio {
		ui.Text(pl.time).Style(crumbText, s.NoShrink(true))
		ui.Spacer()
	} else {
		pl.seekLine(vs.hold, func() float32 { return hPeek })
	}
	ui.Row().Style(rowC, s.Gap(4), s.NoShrink(true)).Children(func() {
		pl.a.volumeControl(vs.hold)
		pl.a.rateButton(vs)
		ui.Box().Style(iconButton, s.Width(28), s.Height(28), s.When(pl.loop.Get, iconButtonOn)).Label("繰り返し再生").Tooltip("繰り返し再生").
			Checked(pl.loop).OnClick(func() { pl.loop.Set(!pl.loop.Peek()) }).Children(func() { ui.Icon(icRepeat).Style(s.FontSize(16)) })
		if !audio {
			vs.fullButton()
		}
	})
}

// rateButton は再生速度を選ぶボタン。メニューを開いているあいだは操作の帯を隠さず、帯を隠すときはメニューも閉じる。
func (a *App) rateButton(vs *viewerState) {
	rate := func() float64 { return a.playback.Get().Rate }
	btn := ui.Row().Style(rowC, s.Gap(2), s.Height(28), s.Padding(0, 6), s.Radius(rMd), s.FontSize(fsMeta), s.TextColor(cInk), pressFace,
		s.When(func() bool { return rate() != 1 }, s.TextColor(cAccentInk))).
		Label(func() string { return "再生速度：" + rateText(rate()) }).Tooltip("再生速度")
	open := dropMenu(btn, ui.SideTop, s.End, func(m *ui.Menu) {
		for _, v := range rates {
			m.Item(rateText(v)).Radio(a.playback.Peek().Rate == v).OnClick(func() { a.setPlayback(func(p *Playback) { p.Rate = v }) })
		}
	})
	ui.Watch(open.Get, func(on, was bool) {
		if on != was {
			vs.hold(on)
		}
	})
	ui.Watch(vs.idle.Get, func(idle, _ bool) {
		if idle {
			open.Set(false)
		}
	})
	btn.Style(s.When(open.Get, s.Background(cHover))).Children(func() {
		ui.Text(func() string { return rateText(rate()) }).ContentTransition(swapText)
		ui.Icon(icChevD).Style(s.FontSize(11), s.NoShrink(true))
	})
}

// playButton は再生と一時停止のボタン。on は再生しているか。
func playButton(on func() bool, run func(), side float32) {
	ui.Box().Style(playKnob, s.Width(side), s.Height(side), s.Radius(side/2)).Label("再生 / 一時停止").Tooltip("再生 / 一時停止（Space）").
		OnClick(run).Children(func() {
		ui.Icon(func() *ui.SVG {
			if on() {
				return icPause
			}
			return icPlay
		}).ContentTransition(swapText)
	})
}

// volumeControl は消音のボタンと音量のスライダー。0 まで下げると消音にし、消音を解くと前の音量に戻る。hold はスライダーをつかんだときと離したとき。
func (a *App) volumeControl(hold func(bool)) {
	level := ui.NewSignal(a.playback.Peek().loud())
	ui.Watch(a.playback.Get, func(v, _ Playback) { level.Set(v.loud()) })
	ui.Watch(level.Get, func(v, _ float64) {
		if v == a.playback.Peek().loud() {
			return
		}
		a.setPlayback(func(p *Playback) {
			if p.Muted = v == 0; v > 0 {
				p.Volume = v
			}
		})
	})
	label := func() string {
		if a.playback.Get().Muted {
			return "消音を解除"
		}
		return "消音"
	}
	ui.Box().Style(iconButton, s.Width(28), s.Height(28)).Label(label).Tooltip(func() string { return label() + "（M）" }).OnClick(a.toggleMuted).
		Children(func() {
			ui.Icon(func() *ui.SVG {
				if a.playback.Get().Muted {
					return icMuted
				}
				return icVolume
			}).Style(s.FontSize(16))
		})
	ui.Slider(level, 0, 1).Label("音量").Style(s.Width(72), s.NoShrink(true)).OnPress(hold)
}

// wave は波形で再生位置を出す。クリックとドラッグで動かせる。
func (pl *player) wave(data func() []byte, bar, gap float32) ui.Element {
	return drawWave(ui.SliderBase(pl.seek, 0, pl.length).Label("再生位置").Style(s.Cursor(s.CursorPointer)).OnKey(pl.key), data, bar, gap,
		func() float64 { return pl.seek.Get() / pl.length() })
}

// drawWave は el に波形を描き、done の割合まで色を付ける。bar と gap は棒の幅と間。
func drawWave(el ui.Element, data func() []byte, bar, gap float32, done func() float64) ui.Element {
	var levels []float32
	el.Draw(func(p *ui.Painter, r ui.Rect) {
		if n := max(1, int((r.W+gap)/(bar+gap))); n != len(levels) {
			levels = waveLevels(ui.Untrack(data), n)
		}
		pitch := r.W / float32(len(levels))
		bars := func(c s.Color) {
			for i, v := range levels {
				h := max(bar, v*r.H)
				p.Fill(ui.Rect{X: r.X + float32(i)*pitch + (pitch-bar)/2, Y: r.Y + (r.H-h)/2, W: bar, H: h}, c, bar/2)
			}
		}
		bars(cLineStrong)
		past := r
		past.W *= float32(min(ui.Untrack(done), 1))
		p.Clip(past, 0, func() { bars(cAccent) })
	})
	ui.Watch(func() int { return len(data()) }, func(int, int) {
		levels = nil
		el.Repaint()
	})
	ui.Watch(done, func(float64, float64) { el.Repaint() })
	return el
}

// waveLevels は波形を n 本の棒の高さ（0〜1）にする。棒は受け持つ区間の強さの平均で、いちばん高い棒を 1 とする。
func waveLevels(wave []byte, n int) []float32 {
	out := make([]float32, n)
	if len(wave) == 0 {
		return out
	}
	top := 0.0
	power := make([]float64, n)
	for i := range power {
		from := min(i*len(wave)/n, len(wave)-1)
		part := wave[from:min(max((i+1)*len(wave)/n, from+1), len(wave))]
		for _, v := range part {
			power[i] += float64(v) * float64(v)
		}
		power[i] = math.Sqrt(power[i] / float64(len(part)))
		top = max(top, power[i])
	}
	if top > 0 {
		for i, v := range power {
			out[i] = float32(v / top)
		}
	}
	return out
}

// waved は波形を作り終えた項目。
type waved struct {
	lib string
	ids []string
}

// waveOf は音声の波形。コアがあとから作るので、できた知らせと項目の更新で読み直す。まだなければ空。
func (a *App) waveOf(it *Item) func() []byte {
	wave := ui.NewSignalFunc[[]byte](nil, nil)
	load := func() {
		method, p := "items.waveform", map[string]any{"library": it.Lib, "id": it.ID}
		if e := it.Entry; e != nil {
			method = "archive.waveform"
			p["id"], p["path"] = e.box.id, e.path
		}
		go func() {
			var r core.Bytes
			if err := a.call(method, p, &r); err == nil && len(r.Data) > 0 {
				a.post(func() { wave.Set(r.Data) })
			}
		}()
	}
	ui.Watch(func() string {
		d := it.Data.Get()
		return fmt.Sprintf("%.0f/%s", d.Mtime, d.Thumb)
	}, func(string, string) { load() })
	ui.Watch(a.waved.Get, func(w, _ *waved) {
		if w != nil && w.lib == it.Lib && slices.Contains(w.ids, it.ID) {
			load()
		}
	})
	return wave.Get
}

func clock(d time.Duration) string {
	t := int(d.Seconds())
	if t >= 3600 {
		return fmt.Sprintf("%d:%02d:%02d", t/3600, t/60%60, t%60)
	}
	return fmt.Sprintf("%d:%02d", t/60, t%60)
}
