package main

import (
	"cmp"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/egoist/mygo"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/video"

	"github.com/4OF-fof/patchouli/sdk/go/core"
)

var (
	viewerRoot = s.Of(absFill, s.Direction(s.Horizontal), s.Align(s.Stretch), s.Background(cStage),
		ui.Animate(&ui.Transition{Animation: fadeQuick, Opacity: true, ExitDuration: 120 * time.Millisecond}),
		s.Enter(s.Opacity(0)), s.Exit(s.Opacity(0)))
	viewerStage = s.Of(s.Position(s.Absolute), s.Left(0), s.Top(hToolbar), s.Bottom(0), s.Overflow(s.Clip), ui.Animate(&paneGlide))
	viewerTop   = s.Of(rowC, s.Height(hToolbar), s.NoShrink(true), s.Gap(6), s.Padding(0, 12))
	navSide     = s.Of(s.Position(s.Absolute), s.Width(40), s.Height(40), s.Radius(20), center, s.FontSize(20),
		s.TextColor(cInk), s.Background(cOverlay), s.Cursor(s.CursorPointer), s.Opacity(0),
		s.GroupHover(s.Opacity(1)), s.Hover(s.Scale(1.06)), s.Pressed(s.Scale(0.94)),
		ui.Animate(&ui.Transition{Animation: springLift, Opacity: true, Pose: true}))
	detailBox = s.Of(s.Width(wDetail), s.NoShrink(true), s.Background(cPaper), s.BorderWidth(0, 0, 0, 1), s.BorderColor(cLine),
		ui.Animate(&ui.Transition{Animation: springSoft, Pose: true}), s.Enter(s.X(wDetail)), s.Exit(s.X(wDetail)))
	playKnob = s.Of(s.Width(34), s.Height(34), s.Radius(17), center, s.FontSize(15), s.Background(cInk), s.TextColor(cStage),
		s.Cursor(s.CursorPointer), s.Hover(s.Scale(1.06)), s.Pressed(s.Scale(0.94)), faceMotion)
)

func (a *App) openViewer(id string) {
	if a.item(id) == nil {
		return
	}
	if !a.picks.Peek()[id] {
		a.pickOne(id)
	}
	a.selected.Set(id)
	a.main.dir.Set(0)
	// 置き場所の大きさを先に決め、カードが一覧ごと暗くなる前に飛ばし始める
	win := a.ctx.Size().Peek()
	if a.detail.Peek() {
		win.Width -= wDetail
	}
	a.main.stage.Set(ui.Size{Width: win.Width, Height: win.Height - hToolbar})
	a.viewer.Set(id)
	if it := a.item(id); it != nil && !it.Trashed {
		a.requestWork(it.Lib, []string{id}, "high")
	}
}

func (a *App) closeViewer() {
	id := a.viewer.Peek()
	if id == "" {
		return
	}
	a.scrollTo(id)
	a.returning = id
	a.viewer.Set("")
	a.ctx.After(16*time.Millisecond, func() {
		a.returning = ""
		if a.gridEl.Valid() {
			a.gridEl.Focus()
		}
	})
}

// popOut はビューアで見ている項目を新しいウィンドウに移し、一覧へ戻る。
func (a *App) popOut() {
	if it := a.item(a.viewer.Peek()); it != nil && !it.Trashed {
		a.openWindow(it)
		a.closeViewer()
	}
}

func (a *App) step(d int) {
	shown := a.order.Peek()
	cur := a.viewer.Peek()
	i := slices.IndexFunc(shown, func(it *Item) bool { return it.ID == cur })
	if i < 0 {
		return
	}
	j := i + d
	if j < 0 || j >= len(shown) {
		return
	}
	next := shown[j]
	a.main.dir.Set(d)
	a.viewer.Set(next.ID)
	a.pickOne(next.ID)
	if !next.Trashed {
		a.requestWork(next.Lib, []string{next.ID}, "high")
	}
}

// viewerState は項目を 1 つずつ出すビューアの状態。一覧に重ねるものと、別ウィンドウごとのものがある。
type viewerState struct {
	// ctx はビューアを出しているウィンドウ
	ctx *ui.Context
	// stage は項目の置き場所の大きさ。一覧に重ねるときは開くときに決めておき、カードを初めのコマから正しい枠へ飛ばす
	stage *ui.Signal[ui.Size]
	// dir は前後へ送った向き
	dir *ui.Signal[int]
	pad stagePad
	// open はノートのリンクの項目を開く
	open   func(id string)
	player *ui.VideoPlayer
	// arc は出しているアーカイブの中身。ほかの項目を出していれば nil
	arc *archive
	// web は出しているページ。ほかの項目を出していれば nil
	web *webPage
	// note は編集できるノート。ほかの項目を出していれば nil
	note *noteEditor
	// home は書き終えたらフォーカスを戻す、ビューアのキーを受ける部品
	home ui.Element
	// window はビューアを出しているウィンドウ。WebView はここに作る
	window func() *mygo.Window
}

// stagePad は項目の置き場所の余白。x は左右
type stagePad struct{ top, x, bottom float32 }

func newViewerState(pad stagePad) *viewerState {
	return &viewerState{stage: ui.NewSignal(ui.Size{}), dir: ui.NewSignal(0), pad: pad}
}

// viewerLayer は背景・上の帯・右の列の層と、項目の層を重ねる。背景は閉じるときに薄くなって消えるので、
// 項目を中に入れると飛んでいるあいだ一緒に透ける。
func (a *App) viewerLayer() {
	vs := a.main
	vs.open = a.openViewer
	vs.window = func() *mygo.Window { return mainWindow }
	onKey := func(ev ui.KeyEvent) bool { return a.viewerKey(ev, vs) }
	root := ui.Row().Style(viewerRoot).Focusable().FocusRing(false).OnKey(onKey)
	a.viewerEl, vs.home = root, root
	root.Children(func() {
		ui.Column().Style(s.Grow(1), s.MinWidth(0), ui.Animate(&paneGlide)).Children(a.viewerBar)
		ui.Show(a.detail, func() {
			ui.Column().Style(detailBox).Children(func() {
				// 切り替えのボタンと窓のボタンの下から中身を始める
				ui.Box().DragWindow().Style(s.NoShrink(true), s.Height(hToolbar))
				ui.DynamicOn(a.viewer.Get, func(id string) {
					ui.Column().Style(detailPage).Children(func() { a.details(id) })
				})
			})
		})
		overBar(func(bar ui.TitleBar) s.Attr { return s.Right(bar.Right + 8) }, a.detailButton)
	})
	stage := ui.Box().Style(viewerStage, s.Dynamic(func() s.Attr {
		if a.detail.Get() {
			return s.Right(wDetail)
		}
		return s.Right(0)
	})).Group().Focusable().FocusRing(false).OnKey(onKey)
	vs.fill(stage, a.step, func() {
		ui.DynamicOn(a.viewer.Get, func(id string) {
			if it := a.item(id); it != nil {
				a.media(it, vs)
			}
		})
	})
	a.ctx.After(16*time.Millisecond, func() {
		if root.Valid() {
			root.Focus()
		}
	})
}

// fill は項目の置き場所 stage に項目と前後のボタンを置く。アーカイブの中のファイルを開いていれば、ボタンはその前後へ送る。
func (vs *viewerState) fill(stage ui.Element, outer func(int), item func()) {
	step := func(d int) {
		if vs.arc == nil || !vs.arc.step(d) {
			outer(d)
		}
	}
	stage.ChildExit(s.Dynamic(func() s.Attr {
		return s.Of(s.Opacity(0), s.X(float32(-60*vs.dir.Get())))
	}))
	ui.Watch(stage.Size().Get, func(v, _ ui.Size) {
		if v.Width > 0 {
			vs.stage.Set(v)
		}
	})
	stage.Children(func() {
		item()
		ui.Box().Style(navSide, s.Left(16), s.Top(s.Percent(50)), s.Y(-20)).Tooltip("前へ（←）").
			OnClick(func() { step(-1) }).Children(func() { ui.Icon(icChevL) })
		ui.Box().Style(navSide, s.Right(16), s.Top(s.Percent(50)), s.Y(-20)).Tooltip("次へ（→）").
			OnClick(func() { step(1) }).Children(func() { ui.Icon(icChevR) })
	})
}

func (a *App) viewerBar() {
	c := ui.Current()
	bar := c.TitleBar()
	ui.Row().DragWindow().Style(viewerTop, s.Dynamic(func() s.Attr {
		right := float32(12)
		if !a.detail.Get() {
			right = bar.Get().Right + 8 + hControl + 6
		}
		return s.Padding(0, right, 0, 12)
	})).Children(func() {
		ui.Box().Style(iconButton).Tooltip("閉じる（Esc）").OnClick(a.closeViewer).Children(func() { ui.Icon(icClose).Style(s.FontSize(16)) })
		headRow(a.viewer.Get, func(id string) {
			ui.Text(func() string {
				if it := a.item(id); it != nil {
					return titleOf(it.Data.Get())
				}
				return ""
			}).Style(titleText, s.MinWidth(0), s.Padding(0, 2, 0, 0)).ContentTransition(swapText)
			ui.Text(func() string {
				shown := a.order.Get()
				i := slices.IndexFunc(shown, func(it *Item) bool { return it.ID == id })
				if i < 0 {
					return ""
				}
				return fmt.Sprintf("%s / %s", countText(i+1), countText(len(shown)))
			}).Style(crumbText, slide, s.NoShrink(true)).ContentTransition(rollText)
		})
		ui.Show(func() bool { it := a.item(a.viewer.Get()); return it != nil && !it.Trashed }, func() {
			ui.Box().Style(iconButton).Label("新しいウィンドウで開く").Tooltip("新しいウィンドウで開く（Shift Enter）").OnClick(a.popOut).
				Children(func() { ui.Icon(icExternal) })
		})
	})
}

func (a *App) viewerKey(ev ui.KeyEvent, vs *viewerState) bool {
	if ev.Mods&ui.Alt != 0 {
		return false
	}
	if vs.writing() {
		return vs.stopWriting(ev)
	}
	if vs.itemKey(ev) {
		return true
	}
	switch ev.Key {
	case ui.KeyEscape, ui.KeySpace:
		a.closeViewer()
	case ui.KeyLeft:
		a.step(-1)
	case ui.KeyRight:
		a.step(1)
	case ui.KeyEnter:
		if ev.Mods&ui.Shift == 0 {
			return false
		}
		a.popOut()
	case ui.KeyI:
		a.toggleDetail()
	default:
		return false
	}
	return true
}

// writing はノートの本文にフォーカスがあるか。その間、ビューアのキーは効かない。
func (vs *viewerState) writing() bool { return vs.note != nil && vs.note.el.FocusWithin() }

// stopWriting は Esc で本文から抜け、キーをビューアに戻す。
func (vs *viewerState) stopWriting(ev ui.KeyEvent) bool {
	if ev.Key != ui.KeyEscape {
		return false
	}
	vs.home.Focus()
	return true
}

// itemKey は出している項目が先に受けるキー。
func (vs *viewerState) itemKey(ev ui.KeyEvent) bool {
	return vs.playerKey(ev) || vs.arc != nil && vs.arc.key(ev)
}

// playerKey は動画か音声を出しているときの再生のキー。
func (vs *viewerState) playerKey(ev ui.KeyEvent) bool {
	p := vs.player
	if p == nil {
		return false
	}
	switch ev.Key {
	case ui.KeySpace:
		togglePlay(p)
	case ui.KeyJ:
		p.Seek(max(0, p.Position()-5*time.Second))
	case ui.KeyL:
		p.Seek(p.Position() + 5*time.Second)
	case ui.KeyM:
		p.SetMuted(!p.Muted())
	default:
		return false
	}
	return true
}

func togglePlay(p *ui.VideoPlayer) {
	if p.Playing() {
		p.Pause()
	} else {
		p.Play()
	}
}

func (a *App) media(it *Item, vs *viewerState) {
	d := it.Data.Peek()
	enter := s.Of()
	if dir := vs.dir.Peek(); dir != 0 {
		enter = s.Enter(s.Opacity(0), s.X(float32(60*dir)))
	}
	pad := s.Padding(vs.pad.top, vs.pad.x, vs.pad.bottom)
	if it.Entry == nil && isArchive(it) {
		pad = s.Of()
		if vs.dir.Peek() == 0 {
			enter = s.Enter(s.Opacity(0))
		}
	}
	if it.Entry == nil && isShortcut(d) {
		pad = s.Padding(0, vs.pad.x, vs.pad.bottom)
	}
	wrap := ui.Box().Style(absFill, pad, center,
		ui.Animate(&ui.Transition{Animation: springGlide, Opacity: true, Pose: true}), enter)
	wrap.Children(func() {
		switch kindOf(d) {
		case KindImage:
			a.imageView(it, vs)
		case KindVideo, KindAudio:
			a.playerView(it, vs)
		case KindNote:
			a.noteView(it, vs)
		default:
			card := func() {
				ui.Column().Style(s.Width(260), s.Height(320), s.Radius(rLg), s.Overflow(s.Clip), ui.Animate(a.cellFly(it.ID))).Children(func() {
					a.tile(it)
				})
			}
			switch {
			case it.Entry != nil:
				it.Entry.box.ar.fileView(it, card)
			case isArchive(it):
				a.archiveView(it, vs)
			case isShortcut(d):
				a.webView(it, vs, card)
			default:
				card()
			}
		}
	})
}

// mediaFrame は元の縦横比のまま項目の置き場所に収めた枠を返す。bottom は枠の下に空ける高さ。
// seen は項目の大きさがわからないときに使う、届いた画像の縦横比。まだなければ 0。
func (vs *viewerState) mediaFrame(it *Item, bottom float32, seen func() float32) func() ui.Rect {
	aspect := ui.NewMemo(func() float32 {
		d := it.Data.Get()
		if d.Width > 0 && d.Height > 0 {
			return float32(d.Width) / float32(d.Height)
		}
		return cmp.Or(seen(), aspectOf(d))
	})
	return func() ui.Rect {
		st := vs.stage.Get()
		area := ui.Size{Width: max(st.Width-2*vs.pad.x, 0), Height: max(st.Height-vs.pad.top-vs.pad.bottom-bottom, 0)}
		x, y, w, h := fitIn(area, aspect.Get())
		return ui.Rect{X: x, Y: y, W: w, H: h}
	}
}

// mediaBox は frame の枠に項目を置き、一覧のカードとのあいだを飛ばす。
func (a *App) mediaBox(it *Item, frame func() ui.Rect, view func()) {
	ui.Box().Style(fill).Children(func() {
		ui.Box().Style(s.Position(s.Absolute), s.Radius(rMd), s.Overflow(s.Clip), s.Background(cCard), ui.Animate(a.cellFly(it.ID)),
			s.Dynamic(func() s.Attr {
				r := frame()
				return s.Of(s.Left(r.X), s.Top(r.Y), s.Width(r.W), s.Height(r.H))
			})).Children(view)
	})
}

// fitFrame は frame とほぼ同じ縦横比の画像なら枠いっぱいに出す。サムネイルと元の画像で縦横比の端数が違っても、入れ替わるときに 1 画素もずれない。
func fitFrame(frame func() ui.Rect, shape float32) ui.Fit {
	if r := ui.Untrack(frame); r.H <= 0 || !sameShape(r.W/r.H, shape) {
		return ui.Contain
	}
	return ui.FillBox
}

// shapeOf は縦横比。大きさがなければ 0。
func shapeOf(w, h int) float32 {
	if h == 0 {
		return 0
	}
	return float32(w) / float32(h)
}

func sameShape(a, b float32) bool {
	return a > 0 && b > 0 && math.Abs(float64(a/b)-1) <= 0.02
}

// landing は開いた項目や前後へ送った項目が置き場所に着くまでの時間。着くまでは大きな画像に入れ替えず、動きを止めない。
var landing = springFly.Spring.Duration

// imageView は元の画像を読み、読み終えるまではサムネイルを同じ枠に出す。GIF は置き場所に着いてから動かす。
func (a *App) imageView(it *Item, vs *viewerState) {
	type full struct {
		src  string
		side int
	}
	thumb := ui.NewMemo(func() string { return a.thumbSource(it, it.Data.Get()) })
	first, _ := a.nearThumb(thumb.Peek(), 0)
	seen := ui.NewSignal(float32(0))
	frame := vs.mediaFrame(it, 0, seen.Get)
	file := ui.NewMemo(func() full {
		d, r := it.Data.Get(), frame()
		side := max(r.W, r.H)
		if d.Width == 0 && seen.Get() == 0 {
			// 縦横比がわかると枠が広がりうるので、読み直さずに済む大きさで読む
			st := vs.stage.Get()
			side = max(st.Width, st.Height)
		}
		return full{src: a.fullSource(it, d), side: fullSide(vs.ctx, side)}
	})
	if f := file.Peek(); f.src != "" {
		if b := a.thumbs.Get(f.src, f.side); b != nil {
			first = b
		}
	}
	pics := newPictures(vs.ctx, first)
	ui.Watch(pics.shape, func(r, _ float32) {
		if r > 0 && !sameShape(seen.Peek(), r) {
			seen.Set(r)
		}
	})
	ui.Watch(thumb.Get, func(src, _ string) {
		if src != "" && pics.last() == nil {
			pics.sharper(a.thumbs.Load(src, thumbSides[len(thumbSides)-1], a.post, pics.sharper))
		}
	})
	landed := ui.NewSignal(false)
	var held *ui.Bitmap
	ui.OnCleanup(vs.ctx.After(landing, func() {
		landed.Set(true)
		pics.sharper(held)
	}))
	show := func(b *ui.Bitmap) {
		if b != nil && it.Entry != nil {
			it.Entry.sized(it, b)
		}
		if !landed.Peek() && pics.last() != nil {
			held = b
			return
		}
		pics.sharper(b)
	}
	failed := ui.NewSignal(false)
	ui.Watch(file.Get, func(f, was full) {
		if f.src == "" || f.src == was.src && f.side <= was.side {
			return
		}
		show(a.thumbs.Load(f.src, f.side, a.post, func(b *ui.Bitmap) {
			failed.Set(b == nil)
			show(b)
		}))
	})
	moving := ui.NewSignal[*ui.VideoPlayer](nil)
	ui.Watch(func() string {
		if d := it.Data.Get(); landed.Get() && isGIF(d) {
			return a.fileSource(it, d)
		}
		return ""
	}, func(src, _ string) {
		if src != "" {
			ui.OnCleanup(a.openGIF(src, moving.Set))
		}
	})
	a.mediaBox(it, frame, func() {
		pics.view(func(b *ui.Bitmap) ui.Fit { return fitFrame(frame, shapeOf(b.Size())) })
		// 一覧で札だったカードは、届くまで札のまま飛ばす
		ui.Show(func() bool { return !pics.shown() && (failed.Get() || thumb.Get() == "") }, func() { a.tile(it) })
		ui.DynamicOn(moving.Get, func(p *ui.VideoPlayer) {
			if p != nil {
				ui.OnCleanup(p.Close)
				fit := ui.Untrack(func() ui.Fit { return fitFrame(frame, shapeOf(p.Size())) })
				ui.Video(p).Fit(fit).Style(absFill, gifGround)
			}
		})
	})
}

func fitIn(sz ui.Size, r float32) (x, y, w, h float32) {
	w, h = sz.Width, sz.Width/r
	if h > sz.Height {
		h, w = sz.Height, sz.Height*r
	}
	return (sz.Width - w) / 2, (sz.Height - h) / 2, w, h
}

const (
	hTransport = 34
	audioSide  = 240
)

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

func isGIF(d core.Item) bool { return strings.EqualFold(d.Ext, "gif") }

// gifGround は動いている GIF の地。下の静止画が透明なところから見えないように隠す。
var gifGround = s.Background(cCard)

// openGIF は GIF を裏で読み、くり返し再生するものを主スレッドで done に渡す。動かない GIF では呼ばない。返した関数で取りやめる。
func (a *App) openGIF(src string, done func(*ui.VideoPlayer)) (cancel func()) {
	live := true
	go func() {
		data, err := a.readSource(src)
		if err != nil {
			return
		}
		d, err := ui.NewGIFDecoder(data)
		if err != nil || !hasFrames(d, 2) {
			return
		}
		a.post(func() {
			if !live {
				return
			}
			if p, err := ui.NewVideoPlayer(d); err == nil {
				done(p.SetLoop(true))
			}
		})
	}()
	return func() { live = false }
}

// hasFrames は d に n コマ以上あるか。確かめたら初めに戻す。
func hasFrames(d ui.VideoDecoder, n int) bool {
	for range n {
		if _, err := d.Next(); err != nil {
			return false
		}
	}
	return d.Rewind() == nil
}

// playerView は動画と音声。置き場所に着くまではサムネイルだけを飛ばし、着いてからファイルを開いて映像を上に重ねる。
func (a *App) playerView(it *Item, vs *viewerState) {
	audio := kindOf(it.Data.Peek()) == KindAudio
	frame := vs.mediaFrame(it, hTransport+12, func() float32 { return 0 })
	if audio {
		full := frame
		frame = func() ui.Rect {
			r := full()
			cx, cy := r.X+r.W/2, r.Y+r.H/2
			return ui.Rect{X: cx - audioSide/2, Y: cy - audioSide/2, W: audioSide, H: audioSide}
		}
	}
	player := ui.NewSignal[*ui.VideoPlayer](nil)
	failed := ui.NewSignal("")
	open := func() {
		p, err := a.openMedia(it)
		if err != nil {
			failed.Set(err.Error())
			return
		}
		vs.player = p
		player.Set(p)
	}
	landed := ui.NewSignal(false)
	cancel := vs.ctx.After(landing, func() { landed.Set(true) })
	ui.Watch(func() bool { it.Data.Get(); return landed.Get() && it.readable() }, func(ready, _ bool) {
		if ready {
			open()
		}
	})
	ui.OnCleanup(func() {
		cancel()
		if p := player.Peek(); p != nil {
			p.Close()
			if vs.player == p {
				vs.player = nil
			}
		}
	})
	a.mediaBox(it, frame, func() {
		r := ui.Untrack(frame)
		a.thumbPic(it, max(r.W, r.H), nil, false, func() { a.tile(it) })
		ui.DynamicOn(player.Get, func(p *ui.VideoPlayer) {
			if p != nil && !audio {
				ui.Video(p).Fit(ui.Contain).Style(absFill)
			}
		})
	})
	ui.Box().Style(s.Position(s.Absolute), s.Left(vs.pad.x), s.Right(vs.pad.x), s.Bottom(vs.pad.bottom), s.Height(hTransport), center).Children(func() {
		ui.Show(func() bool { return failed.Get() != "" }, func() {
			ui.Text(func() string { return "再生に失敗しました：" + failed.Get() }).Style(stateBody, fadeSwap)
		}, func() {
			ui.DynamicOn(player.Get, func(p *ui.VideoPlayer) {
				if p != nil {
					a.transport(p)
				}
			})
		})
	})
}

func (a *App) transport(p *ui.VideoPlayer) {
	seek := ui.NewSignal(ui.Untrack(p.Position).Seconds())
	ui.Watch(func() float64 { return p.Position().Seconds() }, func(v, _ float64) { seek.Set(v) })
	ui.Watch(seek.Get, func(v, _ float64) {
		if math.Abs(v-p.Position().Seconds()) > 0.3 {
			p.Seek(time.Duration(v * float64(time.Second)))
		}
	})
	ui.Row().Style(rowC, s.Gap(12), s.Width(s.Fill), s.MaxWidth(720), s.NoShrink(true), fadeSwap).Children(func() {
		ui.Box().Style(playKnob).Tooltip("再生 / 一時停止（Space）").OnClick(func() { togglePlay(p) }).Children(func() {
			ui.Icon(func() *ui.SVG {
				if p.IsPlaying() {
					return icPause
				}
				return icPlay
			}).ContentTransition(swapText)
		})
		ui.Text(func() string { return clock(p.Position()) }).Style(crumbText, s.NoShrink(true))
		ui.Dynamic(func() {
			ui.Slider(seek, 0, max(p.Duration().Seconds(), 0.001)).Label("再生位置").Style(s.Grow(1))
		})
		ui.Text(func() string { return clock(p.Duration()) }).Style(crumbText, s.NoShrink(true))
	})
}

func clock(d time.Duration) string {
	t := int(d.Seconds())
	if t >= 3600 {
		return fmt.Sprintf("%d:%02d:%02d", t/3600, t/60%60, t%60)
	}
	return fmt.Sprintf("%d:%02d", t/60, t%60)
}

// noteView はノート。アーカイブの中と削除済みのノート、編集の許可がないときは読むだけにする。
func (a *App) noteView(it *Item, vs *viewerState) {
	a.notePaper(it, func() {
		if it.Entry != nil || it.Trashed {
			a.noteRead(it, vs)
			return
		}
		d := a.openNote(it.Lib, it.ID)
		ui.OnCleanup(d.release)
		ui.Show(d.refused, func() { a.noteRead(it, vs) }, func() { a.noteEdit(d, vs) })
	})
}

func (a *App) noteRead(it *Item, vs *viewerState) {
	body := ui.NewSignal("")
	failed := ui.NewSignal("")
	ui.Watch(func() bool { it.Data.Get(); return it.readable() }, func(ready, _ bool) {
		if !ready {
			return
		}
		go func() {
			var text string
			var err error
			if e := it.Entry; e != nil {
				err = a.call("archive.text", map[string]any{"library": it.Lib, "id": e.box.id, "path": e.path}, &text)
				text = withoutFront(text)
			} else {
				err = a.call("notes.read", map[string]any{"library": it.Lib, "id": it.ID}, &text)
			}
			a.post(func() {
				if err != nil {
					failed.Set(err.Error())
					return
				}
				body.Set(text)
			})
		}()
	})
	ui.ScrollView().Style(s.Grow(1), s.MinHeight(0)).Children(func() {
		ui.Column().Style(s.Padding(32, 40)).Children(func() {
			ui.Show(func() bool { return failed.Get() != "" }, func() {
				ui.Text(func() string { return "ノートの読み込みに失敗しました：" + failed.Get() }).Style(stateBody)
			}, func() {
				a.noteBody(body, vs)
			})
		})
	})
}
