package main

import (
	"cmp"
	"context"
	"fmt"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/egoist/mygo"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/4OF-fof/patchouli/sdk/go/core"
)

var (
	viewerRoot = s.Of(absFill, s.Direction(s.Horizontal), s.Align(s.Stretch),
		ui.Animate(&ui.Transition{Animation: fadeQuick, Colors: true, Opacity: true, ExitDuration: 120 * time.Millisecond}),
		s.Enter(s.Opacity(0)), s.Exit(s.Opacity(0)))
	viewerStage = s.Of(s.Position(s.Absolute), s.Left(0), s.Bottom(0), s.Overflow(s.Clip), ui.Animate(&paneGlide))
	viewerTop   = s.Of(rowC, s.Height(hToolbar), s.NoShrink(true), s.Gap(6), s.Padding(0, 12))
	// titleLine は名前と何件目か。文字の大きさが違うので、真ん中ではなくベースラインでそろえる
	titleLine = s.Of(s.Direction(s.Horizontal), s.Align(s.Baseline), s.Gap(4), s.MinWidth(0))
	navSide   = s.Of(s.Position(s.Absolute), s.Width(40), s.Height(40), s.Radius(20), center, s.FontSize(20),
		s.TextColor(cInk), s.Background(cOverlay), s.Cursor(s.CursorPointer), s.Hover(s.Scale(1.06)), s.Pressed(s.Scale(0.94)),
		ui.Animate(&ui.Transition{Animation: moveLift, Opacity: true, Pose: true}))
	detailBox = s.Of(s.Width(wDetail), s.NoShrink(true), s.Background(cPaper), s.BorderWidth(0, 0, 0, 1), s.BorderColor(cLine),
		ui.Animate(&ui.Transition{Animation: moveSoft, Pose: true}), s.Enter(s.X(wDetail)), s.Exit(s.X(wDetail)))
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
	if a.viewer.Peek() == "" {
		a.viewList.Set(slices.Clone(a.order.Peek()))
		a.viewOf = a.orderOf.Peek()
	}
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
	a.main.setFull(false)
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

// stepTo は見ている項目から d の向きに送る先。なければ nil。
func (a *App) stepTo(d int) *Item {
	shown := a.viewList.Get()
	cur := a.viewer.Get()
	i := slices.IndexFunc(shown, func(it *Item) bool { return it.ID == cur })
	if i < 0 {
		return nil
	}
	gone := a.viewGone(a.order.Peek())
	for j := i + d; j >= 0 && j < len(shown); j += d {
		if !gone(shown[j]) {
			return shown[j]
		}
	}
	return nil
}

func (a *App) step(d int) {
	next := a.stepTo(d)
	if next == nil {
		return
	}
	a.main.dir.Set(d)
	a.viewer.Set(next.ID)
	a.pickOne(next.ID)
	if !next.Trashed {
		a.requestWork(next.Lib, []string{next.ID}, "high")
	}
}

// followList はビューアを開いているあいだ、一覧が変わるたびに送る並びを作り直す。一覧の場所や条件が変わったら写し直す。
func (a *App) followList() {
	ui.WatchFunc(a.order.Get, func(live, _ []*Item) {
		if of := a.orderOf.Peek(); of != a.viewOf {
			a.viewOf = of
			a.viewList.Set(slices.Clone(live))
			return
		}
		a.viewList.Set(viewOrder(a.viewList.Peek(), live, a.viewGone(live)))
	}, slices.Equal)
}

// viewGone はビューアの並びから外す項目か。削除された項目と、今の一覧 live から外れた削除済みの項目で、今見ている項目は外さない。
func (a *App) viewGone(live []*Item) func(*Item) bool {
	cur := a.viewer.Peek()
	in := make(map[string]bool, len(live))
	for _, it := range live {
		in[it.ID] = true
	}
	return func(it *Item) bool {
		if it.ID == cur {
			return false
		}
		if it.Trashed {
			return !in[it.ID]
		}
		l := a.lib(it.Lib)
		return l == nil || l.Loaded.Peek() && l.items[it.ID] == nil
	}
}

// viewOrder は list の並びを保ったまま、live にあって list にない項目を、live で直前にある項目の後ろ（なければ先頭）に差し込む。gone の項目は外す。
func viewOrder(list, live []*Item, gone func(*Item) bool) []*Item {
	now := make(map[string]*Item, len(live))
	for _, it := range live {
		now[it.ID] = it
	}
	kept := make(map[string]bool, len(list))
	for _, it := range list {
		if !gone(it) {
			kept[it.ID] = true
		}
	}
	after := map[string][]*Item{}
	prev := ""
	for _, it := range live {
		if kept[it.ID] {
			prev = it.ID
			continue
		}
		after[prev] = append(after[prev], it)
	}
	out := make([]*Item, 0, len(list)+len(live))
	out = append(out, after[""]...)
	for _, it := range list {
		if !kept[it.ID] {
			continue
		}
		out = append(out, cmp.Or(now[it.ID], it))
		out = append(out, after[it.ID]...)
	}
	return out
}

// viewerState は項目を 1 つずつ出すビューアの状態。一覧に重ねるものと、別ウィンドウごとのものがある。
type viewerState struct {
	*viewHost
	// stage は項目の置き場所の大きさ。一覧に重ねるときは開くときに決めておき、カードを初めのコマから正しい枠へ飛ばす
	stage *ui.Signal[ui.Size]
	// dir は前後へ送った向き
	dir *ui.Signal[int]
	pad stagePad
	// open はノートのリンクの項目を開く
	open   func(id string)
	player *player
	// arc は出しているアーカイブの中身。ほかの項目を出していれば nil
	arc *ui.Signal[*archive]
	// web は出しているページ。ほかの項目を出していれば nil
	web *ui.Signal[*webPage]
	// note は編集できるノート。ほかの項目を出していれば nil
	note *noteEditor
	// outline は出しているノートの見出し。ノートを出していなければ nil
	outline *ui.Signal[*noteOutline]
	// home は書き終えたらフォーカスを戻す、ビューアのキーを受ける部品
	home ui.Element
	// current は出している項目。アーカイブの中のファイルを出す状態では nil
	current func() *Item
	// zoom は出している画像の拡大。ほかの項目を出していれば nil
	zoom *zoom
}

// viewHost はビューアを出しているウィンドウと、その全画面の状態。アーカイブの中のファイルを出す状態とも共有する。
type viewHost struct {
	ctx *ui.Context
	// window には WebView も作る
	window func() *mygo.Window
	full   *ui.Signal[bool]
	// byPage は出しているページが自分で全画面にしたか
	byPage *ui.Signal[bool]
	// idle は全画面でカーソルが止まっていて操作を隠しているか、grip はスライダーをつかんでいて隠さないか、last は最後に動いたカーソルの位置
	idle  *ui.Signal[bool]
	grip  bool
	last  ui.Point
	sleep func()
}

// stagePad は項目の置き場所の余白。x は左右
type stagePad struct{ top, x, bottom float32 }

func newViewerState(pad stagePad) *viewerState {
	return &viewerState{
		viewHost: &viewHost{full: ui.NewSignal(false), byPage: ui.NewSignal(false), idle: ui.NewSignal(false), sleep: func() {}},
		stage:    ui.NewSignal(ui.Size{}), dir: ui.NewSignal(0), pad: pad, arc: ui.NewSignal[*archive](nil),
		outline: ui.NewSignal[*noteOutline](nil), web: ui.NewSignal[*webPage](nil),
	}
}

// viewerLayer は背景・上の帯・右の列の層と、項目の層を重ねる。背景は閉じるときに薄くなって消えるので、
// 項目を中に入れると飛んでいるあいだ一緒に透ける。
func (a *App) viewerLayer() {
	vs := a.main
	vs.open = a.openViewer
	vs.window = func() *mygo.Window { return mainWindow }
	vs.current = func() *Item { return a.item(a.viewer.Get()) }
	framed := func() bool { return !vs.bare() }
	onKey := func(ev ui.KeyEvent) bool { return a.viewerKey(ev, vs) }
	root := ui.Row().Style(viewerRoot, s.Background(vs.ground)).Focusable().FocusRing(false).OnKey(onKey)
	a.viewerEl, vs.home = root, root
	root.Children(func() {
		ui.Column().Style(s.Grow(1), s.MinWidth(0), ui.Animate(&paneGlide)).Children(func() { ui.Show(framed, a.viewerBar) })
		ui.Show(func() bool { return a.detail.Get() && framed() }, func() {
			ui.Column().Style(detailBox).Children(func() {
				// 切り替えのボタンと窓のボタンの下から中身を始める
				ui.Box().DragWindow().Style(s.NoShrink(true), s.Height(hToolbar))
				ui.DynamicOn(a.viewer.Get, func(id string) {
					ui.Column().Style(detailPage).Children(func() { a.details(id, vs) })
				})
			})
		})
		ui.Show(framed, func() {
			overBar(func(bar ui.TitleBar) s.Attr { return s.Right(bar.Right + 8) }, a.detailButton)
		})
	})
	stage := ui.Box().Style(viewerStage, s.Dynamic(func() s.Attr {
		switch {
		case vs.bare():
			return s.Of(s.Top(0), s.Right(0))
		case a.detail.Get():
			return s.Of(s.Top(hToolbar), s.Right(wDetail))
		}
		return s.Of(s.Top(hToolbar), s.Right(0))
	}), s.Dynamic(func() s.Attr {
		// 置き場所と一緒に出し入れする項目では、項目の Enter と Exit は働かない
		if a.fillsStage(vs.current()) {
			return glideOver
		}
		return s.Of()
	})).Group().Focusable().FocusRing(false).OnKey(onKey)
	a.followList()
	a.readAhead(vs, func() ([]*Item, int) {
		shown, id := a.viewList.Get(), a.viewer.Get()
		return shown, slices.IndexFunc(shown, func(it *Item) bool { return it.ID == id })
	})
	vs.fill(stage, a.step, func(d int) bool { return a.stepTo(d) != nil }, func() {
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
// outer は項目を送り、can はその向きに送る先があるか。送る先がなければボタンを出さない。
func (vs *viewerState) fill(stage ui.Element, outer func(int), can func(int) bool, item func()) {
	step := func(d int) {
		if ar := vs.arc.Peek(); ar == nil || !ar.step(d) {
			outer(d)
		}
	}
	has := func(d int) bool {
		if ar := vs.arc.Get(); ar != nil {
			if to, inside := ar.stepTo(d); inside {
				return to != nil
			}
		}
		return can(d)
	}
	nav := func(d int, side s.Attr, tip, key, mediaKey string, icon *ui.SVG) {
		// 画面いっぱいのページの上ではカーソルの動きが届かず、出し入れできないので置かない
		ui.Show(func() bool { return has(d) && !(vs.web.Get() != nil && vs.bare()) }, func() {
			tucked(ui.Box().Style(navSide, vs.hover(), side, s.Top(s.Percent(50)), s.Y(-20)), vs.idle.Get).Tooltip(func() string {
				if it := vs.shown(); it != nil && plays(it) {
					return tip + "（" + mediaKey + "）"
				}
				return tip + "（" + key + "）"
			}).
				OnClick(func() { step(d) }).Children(func() { ui.Icon(icon) })
		})
	}
	stage.ChildExit(s.Dynamic(func() s.Attr {
		return s.Of(s.Opacity(0), s.X(float32(-60*vs.dir.Get())))
	}))
	ui.Watch(stage.Size().Get, func(v, _ ui.Size) {
		if v.Width > 0 {
			vs.stage.Set(v)
		}
	})
	stage.OnPointerMove(vs.moved).Style(s.When(vs.idle.Get, s.Cursor(s.CursorNone))).Children(func() {
		item()
		nav(-1, s.Left(16), "前へ", "←", "↑", icChevL)
		nav(1, s.Right(16), "次へ", "→", "↓", icChevR)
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
			ui.Row().Style(titleLine).Children(func() {
				ui.Text(func() string {
					if it := a.item(id); it != nil {
						return titleOf(it.Data.Get())
					}
					return ""
				}).Style(titleText, s.MinWidth(0), s.Padding(0, 2, 0, 0)).ContentTransition(swapText)
				ui.Text(func() string {
					shown := a.viewList.Get()
					i := slices.IndexFunc(shown, func(it *Item) bool { return it.ID == id })
					if i < 0 {
						return ""
					}
					return fmt.Sprintf("%s / %s", countText(i+1), countText(len(shown)))
				}).Style(crumbText, slide, s.NoShrink(true)).ContentTransition(rollText)
			})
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
	vs.held(ev)
	if vs.itemKey(ev) {
		return true
	}
	switch ev.Key {
	case ui.KeyEscape, ui.KeySpace:
		a.closeViewer()
	case ui.KeyLeft, ui.KeyUp:
		a.step(-1)
	case ui.KeyRight, ui.KeyDown:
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
func (vs *viewerState) writing() bool { return vs.note != nil && vs.note.Area().FocusWithin() }

// stopWriting は Esc で本文から抜け、キーをビューアに戻す。
func (vs *viewerState) stopWriting(ev ui.KeyEvent) bool {
	if ev.Key != ui.KeyEscape {
		return false
	}
	vs.home.Focus()
	return true
}

// held は矢印のキーを押しっぱなしにして送っているあいだ、項目を動きなしで入れ替える。動かすと消えていく項目が何枚も透けて重なる。
func (vs *viewerState) held(ev ui.KeyEvent) {
	switch ev.Key {
	case ui.KeyLeft, ui.KeyRight, ui.KeyUp, ui.KeyDown:
		if ev.Repeat {
			vs.ctx.DisableAnimations()
		}
	}
}

// itemKey は出している項目が先に受けるキー。
func (vs *viewerState) itemKey(ev ui.KeyEvent) bool {
	ar := vs.arc.Peek()
	return vs.fullKey(ev) || vs.player.key(ev) || vs.zoomKey(ev) || ar != nil && ar.key(ev)
}

// fillsStage は it が置き場所いっぱいに広がるか。広がるものはカードとのあいだを飛ばさず、その場に出す。
func (a *App) fillsStage(it *Item) bool {
	return it != nil && (it.Entry == nil && a.isArchive(it) || kindOf(it.Data.Peek()) == KindNote)
}

func (a *App) media(it *Item, vs *viewerState) {
	d := it.Data.Peek()
	whole := a.fillsStage(it)
	enter := s.Of()
	if dir := vs.dir.Peek(); dir != 0 {
		enter = s.Enter(s.Opacity(0), s.X(float32(60*dir)))
	} else if whole {
		enter = s.Enter(s.Opacity(0))
	}
	pad := s.Dynamic(func() s.Attr {
		p := vs.room()
		return s.Padding(p.top, p.x, p.bottom)
	})
	switch {
	case whole:
		pad = s.Of()
	case it.Entry == nil && isShortcut(d):
		pad = s.Dynamic(func() s.Attr {
			p := vs.room()
			return s.Padding(0, p.x, p.bottom)
		})
	}
	// Exit は置き場所の ChildExit を効かせるためのもの。向きは ChildExit が決める。続けて送っても消えていく項目が重ならないよう、出ていく動きは短くする
	wrap := ui.Box().Style(absFill, pad, center,
		ui.Animate(&ui.Transition{Animation: moveOpen, Opacity: true, Pose: true, ExitDuration: fadeQuick.Duration}), enter, s.Exit(s.Opacity(0)))
	wrap.Children(func() {
		switch kindOf(d) {
		case KindImage:
			a.imageView(it, vs, wrap)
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
			case a.isArchive(it):
				a.archiveView(it, vs)
			case isShortcut(d):
				a.webView(it, vs, card)
			default:
				card()
			}
		}
	})
}

// mediaFrame は元の縦横比のまま項目の置き場所に収めた枠を返す。bottom は枠の下に空ける高さで、なければ nil。
// seen は項目の大きさがわからないときに使う、届いた画像の縦横比。まだなければ 0。
func (vs *viewerState) mediaFrame(it *Item, bottom, seen func() float32) func() ui.Rect {
	aspect := ui.NewMemo(func() float32 {
		d := it.Data.Get()
		if d.Width > 0 && d.Height > 0 {
			return float32(d.Width) / float32(d.Height)
		}
		return cmp.Or(seen(), aspectOf(d))
	})
	return func() ui.Rect {
		area := vs.area()
		if bottom != nil {
			area.Height = max(area.Height-bottom(), 0)
		}
		x, y, w, h := fitIn(area, aspect.Get())
		return ui.Rect{X: x, Y: y, W: w, H: h}
	}
}

// mediaBox は frame の枠に項目を置き、一覧のカードとのあいだを飛ばす。eased が真の間は、枠が変わったときもなめらかに動かす。
func (a *App) mediaBox(it *Item, vs *viewerState, frame func() ui.Rect, eased func() bool, view func()) {
	fly, glide := a.cellFly(it.ID), a.cellFly(it.ID)
	// 飛んでいるあいだは着いたときの大きさで 1 度だけ並べて縮めて見せる。途中の大きさで並べ直すと、画像の縁がコマごとに画素へ丸められて震える
	fly.ScaleContent = true
	glide.Position, glide.Size = true, true
	ui.Box().Style(fill).Children(func() {
		// 角丸や切り抜きを付けると、飛んでいるあいだ形が変わるたびに切り抜きを CPU で塗り直し、コマを落とす
		ui.Box().Style(s.Position(s.Absolute), s.Background(cCard),
			s.Dynamic(func() s.Attr {
				r, t := frame(), fly
				if eased != nil && eased() {
					t = glide
				}
				return s.Of(ui.Animate(t), s.Left(r.X), s.Top(r.Y), s.Width(r.W), s.Height(r.H))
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
// ばねの Duration は周期で、そのあともまだ動いているので、止まるまでの時間を使う。
var landing = moveFly.Spring.SettleTime()

// imageView は元の画像を読み、読み終えるまではサムネイルを同じ枠に出す。GIF は置き場所に着いてから動かす。stage は拡大の操作を受ける面。
func (a *App) imageView(it *Item, vs *viewerState, stage ui.Element) {
	thumb := ui.NewMemo(func() string { return a.thumbSource(it, it.Data.Get()) })
	first, _ := a.nearThumb(thumb.Peek(), 0)
	seen := ui.NewSignal(float32(0))
	// read は大きさのわからない項目で、はじめに読めた元の画像の大きさ。細かく読み直しても倍率が変わらないよう、差し替えない
	read := ui.NewSignal(ui.Size{})
	z := newZoom(vs, vs.mediaFrame(it, nil, seen.Get), func() ui.Size {
		if d := it.Data.Get(); d.Width > 0 && d.Height > 0 {
			return ui.Size{Width: float32(d.Width), Height: float32(d.Height)}
		}
		return read.Get()
	})
	vs.zoom = z
	ui.OnCleanup(func() {
		if vs.zoom == z {
			vs.zoom = nil
		}
	})
	z.listen(stage)
	frame := z.frame
	file := ui.NewMemo(func() picKey {
		if z.zoomed() {
			d, r := it.Data.Get(), frame()
			return picKey{a.fullSource(it, d), zoomSide(vs.ctx, max(r.W, r.H), d.Ext)}
		}
		return a.wholeKey(it, vs, seen.Get())
	})
	// whole は元の画像を出したか。サムネイルのほうが細かくても元の画像に替え、そのあとは細かいものにだけ替える
	whole := false
	if f := file.Peek(); f.src != "" {
		if b := a.thumbs.Get(f.src, f.side); b != nil {
			first, whole = b, true
		}
	}
	pics := newPictures(vs.ctx, first)
	// 続けて送ったときに、通り過ぎた画像を読むのをやめて今の画像を待たせない
	staying, leave := context.WithCancel(context.Background())
	ui.OnCleanup(leave)
	ui.Watch(pics.shape, func(r, _ float32) {
		if r > 0 && !sameShape(seen.Peek(), r) {
			seen.Set(r)
		}
	})
	ui.Watch(thumb.Get, func(src, _ string) {
		if src != "" && pics.last() == nil {
			rough := func(b *ui.Bitmap) {
				if !whole {
					pics.sharper(b)
				}
			}
			rough(a.thumbs.LoadWhile(staying, picKey{src, thumbSides[len(thumbSides)-1]}, a.post, rough))
		}
	})
	put := func(b *ui.Bitmap) {
		switch {
		case b == nil:
		case whole:
			pics.sharper(b)
		default:
			whole = true
			pics.add(b)
		}
	}
	landed := ui.NewSignal(false)
	var held *ui.Bitmap
	ui.OnCleanup(vs.ctx.After(landing, func() {
		landed.Set(true)
		put(held)
	}))
	show := func(b *ui.Bitmap) {
		if b != nil && it.Entry != nil {
			it.Entry.sized(it, b)
		}
		if !landed.Peek() && pics.last() != nil {
			held = b
			return
		}
		put(b)
	}
	failed := ui.NewSignal(false)
	ui.Watch(file.Get, func(f, was picKey) {
		if f.src == "" || f.src == was.src && f.side <= was.side {
			return
		}
		got := func(b *ui.Bitmap) {
			if b != nil && read.Peek().Width == 0 {
				w, h := a.thumbs.sizeOf(f.src, b)
				read.Set(ui.Size{Width: w, Height: h})
			}
			show(b)
		}
		got(a.thumbs.LoadWhile(staying, f, a.post, func(b *ui.Bitmap) {
			failed.Set(b == nil)
			got(b)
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
	a.mediaBox(it, vs, frame, z.eased, func() {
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
	z.bar()
}

func fitIn(sz ui.Size, r float32) (x, y, w, h float32) {
	w, h = sz.Width, sz.Width/r
	if h > sz.Height {
		h, w = sz.Height, sz.Height*r
	}
	return (sz.Width - w) / 2, (sz.Height - h) / 2, w, h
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

// noteView はノート。アーカイブの中と削除済みのノート、編集の許可がないときは読むだけにする。
func (a *App) noteView(it *Item, vs *viewerState) {
	ui.Column().Style(fill).Children(func() {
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
		ui.Column().Style(noteColumn, s.Padding(noteTop, notePad, 72)).Children(func() {
			ui.Show(func() bool { return failed.Get() != "" }, func() {
				ui.Text(func() string { return "ノートの読み込みに失敗しました：" + failed.Get() }).Style(stateBody)
			}, func() {
				a.readOutline(it, body, vs, a.noteBody(it, body, vs))
			})
		})
	})
}
