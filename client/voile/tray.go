package main

import (
	"math"
	"slices"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"
)

const (
	// trayEdge は角に置いたときの置ける範囲の端との間
	trayEdge = 16
	// trayW × trayH は畳んだ形と受け口の大きさ、trayWide は展開した形の幅
	trayW    = 300
	trayH    = 270
	trayWide = 420
	trayHead = 36
	// 展開した形の格子。trayRows 段を超えたら送る
	trayCols = 4
	trayRows = 3
	trayGap  = 4
	trayPad  = 12
	trayCell = (trayWide - 2 - 2*trayPad - (trayCols-1)*trayGap) / 4.0
	// trayFoot は移動のボタンの行の高さ（展開した形の上の線を除く）
	trayFoot = 6 + 32 + 6
	// trayBarGap は操作の帯と重なるときの帯との間
	trayBarGap = 12
	// 束のカードは見出しとボタンの間を埋める。束の箱はカードの上に trayFanTop 空け、ボタンとの間を trayFanBottom 空ける
	trayFanTop    = 10
	trayFanBottom = 8
	trayCardH     = trayH - 2 - trayHead - (trayFoot - 6) - trayFanTop - trayFanBottom
	trayCardW     = trayCardH * 52 / 68
	trayFanW      = trayCardW + 80
	trayFanH      = trayCardH + trayFanTop
	// trayGlide は投げたトレイが滑る時定数（秒）。速さは trayGlide ごとに 1/e になる
	trayGlide = 0.12
)

// trayFanSpread は束のカードのずらし方。受け口の点線の枠も同じずらし方で並べる。
var trayFanSpread = [2]fanSpread{{12, 0, 4.5}, {16, 0, 6}}

// TrayAt はトレイを置いた位置。Right と Bottom は近い角で、X と Y はその角の側の、置ける範囲の端からの距離。
type TrayAt struct {
	Right, Bottom bool
	X, Y          float32
}

var trayHome = TrayAt{Right: true, Bottom: true, X: trayEdge, Y: trayEdge}

// trayFly はトレイに加わるカードが、一覧のカードから飛んでくるときの鍵。
type trayFly struct{ id string }

type trayMode int

const (
	trayFold trayMode = iota
	trayOpen
	trayTake
)

// tray は項目を一時的に置いておく面。置いているあいだライブラリは変えない。
type tray struct {
	// items は置いた順の項目、in はその ID。from は置いたときに入っていたフォルダで、ほかの操作で変わったら外す
	items *ui.Signal[[]*Item]
	in    *ui.Signal[map[string]bool]
	from  map[string]string
	open  *ui.Signal[bool]
	// taking はカードのドラッグを受ける受け口を出しているか、hot は受け口に重ねているか
	taking, hot *ui.Signal[bool]
	at          *ui.Signal[TrayAt]
	// grab はつかんで動かしているあいだの左上の位置。一覧と右の列を包む行の座標で持つ
	grab *ui.Signal[*ui.Point]
	// flying は一覧のカードから写しを飛ばして加える項目
	flying map[string]bool
	// barW は操作の帯の幅。出していなければ 0
	barW *ui.Signal[float32]
}

func newTray() *tray {
	return &tray{
		items:  ui.NewSignalFunc[[]*Item](nil, slices.Equal),
		in:     ui.NewSignalFunc(map[string]bool{}, nil),
		from:   map[string]string{},
		open:   ui.NewSignal(false),
		taking: ui.NewSignal(false),
		hot:    ui.NewSignal(false),
		at:     ui.NewSignal(trayHome),
		grab:   ui.NewSignal[*ui.Point](nil),
		flying: map[string]bool{},
		barW:   ui.NewSignal[float32](0),
	}
}

func (t *tray) set(list []*Item) {
	in := make(map[string]bool, len(list))
	for _, it := range list {
		in[it.ID] = true
	}
	for id := range t.from {
		if !in[id] {
			delete(t.from, id)
		}
	}
	t.items.Set(list)
	t.in.Set(in)
	// 閉じてから畳んで右下の角へ戻し、その動きを見せない
	if len(list) == 0 {
		t.open.Set(false)
		t.at.Set(trayHome)
	}
}

// has はトレイに id の項目があるか。
func (t *tray) has(id string) bool { return t.in.Get()[id] }

// canTray はトレイに置ける項目か。削除済みとアーカイブの中のファイルは置かない。
func canTray(it *Item) bool { return it != nil && !it.Trashed && it.Entry == nil }

// inTray は items がすべてトレイにあるか。
func (a *App) inTray(items []*Item) bool {
	in := a.tray.in.Peek()
	return len(items) > 0 && !slices.ContainsFunc(items, func(it *Item) bool { return !in[it.ID] })
}

// trayAdd は items をトレイに置く。fly なら一覧のカードから写しを飛ばす。
func (a *App) trayAdd(items []*Item, fly bool) {
	t := a.tray
	now := t.items.Peek()
	in := t.in.Peek()
	var add []*Item
	for _, it := range items {
		if canTray(it) && !in[it.ID] && (len(now) == 0 || it.Lib == now[0].Lib) && !slices.Contains(add, it) {
			add = append(add, it)
		}
	}
	if len(add) == 0 {
		return
	}
	for _, it := range add {
		t.from[it.ID] = it.Data.Peek().Folder
		if fly {
			t.flying[it.ID] = true
		}
	}
	if fly {
		a.ctx.After(springFly.Spring.Duration, func() { clear(t.flying) })
	}
	t.set(append(slices.Clone(now), add...))
}

func (a *App) trayRemove(items []*Item) {
	t := a.tray
	t.set(slices.DeleteFunc(slices.Clone(t.items.Peek()), func(it *Item) bool { return slices.Contains(items, it) }))
}

// trayClear はトレイを空にして閉じる。項目は置く前の場所のまま。
func (a *App) trayClear() { a.tray.set(nil) }

// trayToggle は items をトレイに置く。すべてトレイにあればトレイから外す。置けない項目は除く。
func (a *App) trayToggle(items []*Item) bool {
	items = slices.DeleteFunc(slices.Clone(items), func(it *Item) bool { return !canTray(it) })
	if len(items) == 0 {
		return false
	}
	if a.inTray(items) {
		a.trayRemove(items)
	} else {
		a.trayAdd(items, true)
	}
	return true
}

// trayMenu は項目の右クリックのメニューに、トレイへの追加か削除を足す。
func (a *App) trayMenu(m *ui.Menu, items []*Item) {
	items = slices.DeleteFunc(slices.Clone(items), func(it *Item) bool { return !canTray(it) })
	if len(items) == 0 {
		return
	}
	label := "トレイに追加"
	if a.inTray(items) {
		label = "トレイから削除"
	}
	m.Item(label).Shortcut(ui.Cmd, ui.KeyX).OnClick(func() { a.trayToggle(items) })
	m.Separator()
}

// trayPrune は削除された項目と、ほかの操作でフォルダが変わった項目をトレイから外す。
func (a *App) trayPrune(l *Lib) {
	t := a.tray
	now := t.items.Peek()
	if len(now) == 0 || now[0].Lib != l.ID {
		return
	}
	keep := slices.DeleteFunc(slices.Clone(now), func(it *Item) bool {
		return l.items[it.ID] != it || it.Data.Peek().Folder != t.from[it.ID]
	})
	if len(keep) != len(now) {
		t.set(keep)
	}
}

// trayTake はカードのドラッグを始めたとき、トレイにない項目があれば受け口を出す。
func (a *App) trayTake(items []*Item) {
	in := a.tray.in.Peek()
	if slices.ContainsFunc(items, func(it *Item) bool { return canTray(it) && !in[it.ID] }) {
		a.tray.taking.Set(true)
	}
}

// dragEnd はカードとトレイのドラッグが終わったときに呼ぶ。
func (a *App) dragEnd() {
	a.dragging = nil
	a.tray.taking.Set(false)
	a.tray.hot.Set(false)
}

// trayDest は移動のボタンの行き先。フォルダではそのフォルダ、「すべて」ではフォルダなしへ移し、ほかの場所では移せない。
// すべての項目がすでに行き先にあるときも移せない。
type trayDest struct {
	folder, label string
	ok            bool
}

func (a *App) trayDest() trayDest {
	w := a.where.Get()
	switch w.Kind {
	case PlaceFolder:
		if l := a.lib(w.Lib); l != nil {
			l.Folders.Get()
		}
		return trayDest{folder: w.ID, label: "「" + a.folderName(w.Lib, w.ID) + "」へ移動", ok: a.trayMoves(w.ID)}
	case PlaceAll:
		return trayDest{label: "フォルダなしへ移動", ok: a.trayMoves("")}
	}
	return trayDest{label: "ここへ移動"}
}

// trayMoves はトレイに folder の外の項目があるか。
func (a *App) trayMoves(folder string) bool {
	return slices.ContainsFunc(a.tray.items.Get(), func(it *Item) bool { return it.Data.Get().Folder != folder })
}

// trayMove はトレイの項目をまとめて folder へ移し、トレイを閉じる。
func (a *App) trayMove(folder string) {
	items := a.tray.items.Peek()
	a.trayClear()
	a.moveItems(items, folder)
}

// traySize はトレイの大きさ。展開した形は段の数で高さが変わる。
func traySize(m trayMode, n int) ui.Size {
	if m != trayOpen {
		return ui.Size{Width: trayW, Height: trayH}
	}
	rows := min(max((n+trayCols-1)/trayCols, 1), trayRows)
	grid := float32(rows)*trayCell + float32(rows-1)*trayGap
	return ui.Size{Width: trayWide, Height: 2 + trayHead + grid + trayPad + 1 + trayFoot}
}

// trayRoom は置ける範囲。一覧と右の列を包む行の座標で、左の端はサイドバーの境目。
func (a *App) trayRoom() (left, w, h float32) {
	win := a.ctx.Size().Get()
	return a.pane().left(), win.Width, win.Height - hToolbar
}

// trayPoint は大きさ sz のトレイの左上の位置。操作の帯と横に重なるときは帯の上へずらし、範囲からはみ出すときは内側へ押し戻す。
func (a *App) trayPoint(sz ui.Size) ui.Point {
	t := a.tray
	if g := t.grab.Get(); g != nil {
		return *g
	}
	left, w, h := a.trayRoom()
	at := t.at.Get()
	p := ui.Point{X: left + at.X, Y: at.Y}
	if at.Right {
		p.X = w - sz.Width - at.X
	}
	if at.Bottom {
		p.Y = h - sz.Height - at.Y
	}
	if bw := t.barW.Get(); bw > 0 {
		box := a.paneBox()
		bx, top := box.left+(box.width-bw)/2, h-barBottom-hBar
		if p.X < bx+bw && bx < p.X+sz.Width && p.Y+sz.Height > top-trayBarGap {
			p.Y = top - trayBarGap - sz.Height
		}
	}
	return a.trayClamp(p, sz)
}

func (a *App) trayClamp(p ui.Point, sz ui.Size) ui.Point {
	left, w, h := a.trayRoom()
	p.X = max(left, min(p.X, w-sz.Width))
	p.Y = max(0, min(p.Y, h-sz.Height))
	return p
}

// traySettle は p に離したトレイの位置を、近い角からの距離にする。角に置いた位置からのずれが縦横ともトレイの半分以内なら角に吸い付ける。
func (a *App) traySettle(p ui.Point, sz ui.Size) TrayAt {
	left, w, h := a.trayRoom()
	l, r := p.X-left, w-p.X-sz.Width
	top, bottom := p.Y, h-p.Y-sz.Height
	at := TrayAt{Right: r < l, Bottom: bottom < top, X: l, Y: top}
	if at.Right {
		at.X = r
	}
	if at.Bottom {
		at.Y = bottom
	}
	at.X, at.Y = max(at.X, 0), max(at.Y, 0)
	if at.X-trayEdge <= sz.Width/2 && at.Y-trayEdge <= sz.Height/2 {
		at.X, at.Y = trayEdge, trayEdge
	}
	return at
}

var (
	trayPlace = s.Of(s.Position(s.Absolute),
		ui.Animate(&ui.Transition{Animation: springSoft, Opacity: true, Pose: true, Size: true}),
		s.Enter(s.Opacity(0), s.Scale(0.6)), s.Exit(s.Opacity(0), s.Scale(0.6)))
	trayFrame = s.Of(fill, s.Radius(rLg), s.Background(cCard), s.BorderWidth(1), s.BorderColor(cLine), s.Shadow(barShadow),
		s.Overflow(s.Clip), s.FontSize(fsControl), s.TextColor(cInk),
		ui.Animate(&ui.Transition{Animation: springLift, Colors: true, Shadow: true, Pose: true}))
	trayHot = s.Of(s.BorderColor(cAccent), s.Y(-4),
		s.Shadow(s.BoxShadow{Spread: 1, Color: cAccent}, s.BoxShadow{Y: 10, Blur: 28, Color: s.RGBA(0, 0, 0, 0.26)}))
	trayPage    = s.Of(absFill, fadeSwap)
	trayHeadRow = s.Of(rowC, s.Height(trayHead), s.NoShrink(true), s.Gap(2), s.Padding(0, 6, 0, 12))
	trayButton  = s.Of(iconButton, s.Width(26), s.Height(26))
	trayFanBox  = s.Of(s.Position(s.Absolute), s.Left((trayW-2-trayFanW)/2), s.Bottom(trayFanBottom), s.Width(trayFanW), s.Height(trayFanH),
		s.Cursor(s.CursorPointer))
	trayGrid = s.Of(s.Columns(s.Repeat(trayCols, s.Fr(1))), s.Gap(trayGap), s.Padding(0, trayPad))
	trayTile = s.Of(s.AspectRatio(1), s.Radius(rSm), s.Background(cCard), s.Cursor(s.CursorPointer), s.Pressed(s.Scale(0.97)))
	trayClip = s.Of(absFill, s.Radius(rSm), s.Overflow(s.Clip), s.Background(cCard))
	trayDrop = s.Of(s.Position(s.Absolute), s.Top(3), s.Right(3), s.Width(18), s.Height(18), s.Radius(9), center,
		s.Background(s.RGBA(10, 10, 12, 0.62)), s.TextColor(s.RGB(255, 255, 255)), s.Cursor(s.CursorPointer),
		s.Opacity(0), s.GroupHover(s.Opacity(1)), s.Hover(s.Scale(1.08)), s.Pressed(s.Scale(0.94)),
		ui.Animate(&ui.Transition{Animation: fadeQuick, Opacity: true, Pose: true}))
	trayMoveButton = s.Of(rowC, s.Width(s.Fill), s.Height(32), s.Gap(6), s.Padding(0, 10), s.Justify(s.Center), s.Radius(rMd),
		s.TextColor(cInk), pressFace, s.Pressed(s.Scale(0.97)), s.Disabled(s.Opacity(1), s.TextColor(cFaint), s.Cursor(s.CursorDefault)))
	trayRecess = s.Of(fill, center, s.Radius(rMd), s.Background(cRecess),
		s.Shadow(s.BoxShadow{Y: 2, Blur: 6, Color: s.RGBA(0, 0, 0, 0.16), Inset: true}, s.BoxShadow{Spread: 1, Color: cLine, Inset: true}))
	trayRecessHot = s.Of(absFill, s.Radius(rMd), s.Background(cAccentSoft), s.Opacity(0),
		ui.Animate(&ui.Transition{Animation: springLift, Opacity: true}))
	trayFoldBox = s.Of(absFill, s.Radius(rSm),
		s.BorderWidth(1.5), s.BorderStyle(s.Dashed), s.BorderColor(cLineStrong), s.Background(cRecess), s.Origin(0.5, 1),
		ui.Animate(&ui.Transition{Animation: springLift, Colors: true}))
	trayDim  = s.Of(absFill, s.Radius(rMd), s.Background(cPaper), s.Opacity(0.55), fadeSwap)
	trayMark = s.Of(s.Position(s.Absolute), s.Top(6), s.Left(6), s.Width(20), s.Height(20), s.Radius(rSm), center,
		s.Background(s.RGBA(10, 10, 12, 0.62)), s.TextColor(s.RGB(255, 255, 255)), fadeSwap)
)

// trayMotion は rest の動きのカードを、写しを飛ばして加える項目なら一覧のカードから飛ばし、着いてから rest にする。
func (a *App) trayMotion(it *Item, rest s.Attr) s.Attr {
	t := a.tray
	if !t.flying[it.ID] {
		return rest
	}
	delete(t.flying, it.ID)
	landed := ui.NewSignal(false)
	a.ctx.After(springFly.Spring.Duration+fadeQuick.Duration, func() { landed.Set(true) })
	fly := ui.Animate(&ui.Transition{Animation: springFly, Opacity: true, Pose: true, Match: trayFly{it.ID}, Fly: true})
	return s.Dynamic(func() s.Attr {
		if landed.Get() {
			return rest
		}
		return fly
	})
}

// trayCard は一覧のカードに重ねるトレイの印。トレイにあるあいだは薄くして印を付け、ないあいだは写しを飛ばす元の枠を置く。
func (a *App) trayCard(it *Item) {
	t := a.tray
	ui.Show(func() bool { return t.has(it.ID) }, func() {
		ui.Show(func() bool { return a.viewer.Get() != it.ID }, func() {
			ui.Box().Style(trayDim).PassThrough(true)
			ui.Box().Style(trayMark).PassThrough(true).Children(func() { ui.Icon(icTray).Style(s.FontSize(12)) })
		})
	}, func() {
		ui.Box().Style(absFill, s.Radius(rMd), ui.Animate(&ui.Transition{Animation: springFly, Match: trayFly{it.ID}})).PassThrough(true)
	})
}

// itemDrag は el をつかむと items をカードのドラッグと同じ形で渡すようにする。
func (a *App) itemDrag(el ui.Element, items func() []*Item) {
	el.DragDataFrom(func() transfer.Data { return a.itemsData(items()) }, transfer.DragOptions{
		Operations: transfer.Copy,
		Done:       func(transfer.Result) { a.dragEnd() },
	})
}

// trayLayer は一覧と右の列の上に浮かべるトレイ。項目を置いているあいだと、カードのドラッグを受けるあいだだけ出し、ビューアでは隠す。
func (a *App) trayLayer() {
	t := a.tray
	// 置いた項目のライブラリを見られなくなったら閉じる
	ui.Watch(func() bool {
		items := t.items.Get()
		if len(items) == 0 {
			return false
		}
		a.libs.Get()
		lib := items[0].Lib
		l := a.lib(lib)
		return l == nil || l.Info.Get().Locked || a.phase.Get() != PhaseReady || a.where.Get().Lib != lib
	}, func(gone, _ bool) {
		if gone {
			a.trayClear()
		}
	})
	ui.Show(func() bool { return a.viewer.Get() == "" && (len(t.items.Get()) > 0 || t.taking.Get()) }, a.trayView)
}

func (a *App) trayView() {
	t := a.tray
	mode := ui.NewMemo(func() trayMode {
		switch {
		case t.taking.Get():
			return trayTake
		case t.open.Get():
			return trayOpen
		}
		return trayFold
	})
	size := ui.NewMemo(func() ui.Size { return traySize(mode.Get(), len(t.items.Get())) })
	start := ui.Untrack(func() ui.Point { return a.trayPoint(size.Get()) })
	x, y := ui.NewAnimated(start.X, springSoft), ui.NewAnimated(start.Y, springSoft)
	// 止まっているあいだはレイアウトの位置 home に置き、動きの途中だけ x, y との差を描くときにずらす。ずらしたままの文字は ClearType にならず画素からもずれて荒くなるため
	home := ui.NewSignal(start)
	win := a.ctx.Size().Peek()
	ui.Watch(func() ui.Point { return a.trayPoint(size.Get()) }, func(p, _ ui.Point) {
		home.Set(p)
		// つかんでいるあいだと、ウィンドウの大きさを変えたときは動きを付けない
		if now := a.ctx.Size().Peek(); t.grab.Peek() != nil || now != win {
			win = now
			x.Jump(p.X)
			y.Jump(p.Y)
			return
		}
		// 離して滑らせている行き先なら、その動きのまま
		if x.Target() == p.X && y.Target() == p.Y {
			return
		}
		x.Set(p.X)
		y.Set(p.Y)
	})
	place := ui.Box().Style(trayPlace,
		ui.LivePose(func() s.Transform {
			h := home.Get()
			return s.Transform{X: x.Get() - h.X, Y: y.Get() - h.Y}
		}),
		s.Dynamic(func() s.Attr {
			sz, h := size.Get(), home.Get()
			return s.Of(s.Left(h.X), s.Top(h.Y), s.Width(sz.Width), s.Height(sz.Height))
		}),
		s.Dynamic(func() s.Attr {
			at := t.at.Get()
			return s.Origin(side(at.Right), side(at.Bottom))
		}))
	place.Children(func() {
		frame := ui.Box().Style(trayFrame, s.When(func() bool { return mode.Get() == trayTake && t.hot.Get() }, trayHot))
		a.trayGrab(frame, x, y, size)
		frame.Children(func() {
			ui.DynamicOn(mode.Get, func(m trayMode) {
				switch m {
				case trayTake:
					a.trayTaker()
				case trayOpen:
					ui.Column().Style(trayPage).Children(func() {
						a.trayHeadRow(true)
						a.trayGridView()
						a.trayFootRow(true)
					})
				default:
					ui.Column().Style(trayPage).Children(func() {
						a.trayHeadRow(false)
						a.trayFanView()
						a.trayFootRow(false)
					})
				}
			})
		})
	})
}

func side(far bool) float32 {
	if far {
		return 1
	}
	return 0
}

// trayGrab は frame の地の部分をつかんでトレイを動かせるようにする。離したら投げた勢いで滑らせ、止まる位置の近い角からの距離を覚える。
func (a *App) trayGrab(frame ui.Element, x, y *ui.Animated, size *ui.Memo[ui.Size]) {
	t := a.tray
	var press, from ui.Point
	var moves flick
	pressed := false
	frame.OnPointer(func(ev ui.PointerEvent) {
		switch ev.Kind {
		case ui.PointerPress:
			if ev.Button == 0 {
				press, from, pressed = ev.Window, ui.Point{X: x.Peek(), Y: y.Peek()}, true
				moves = moves[:0]
				moves.add(ev.Window)
			}
		case ui.PointerMove:
			if !pressed {
				return
			}
			dx, dy := ev.Window.X-press.X, ev.Window.Y-press.Y
			if t.grab.Peek() == nil && math.Hypot(float64(dx), float64(dy)) < 3 {
				return
			}
			moves.add(ev.Window)
			p := a.trayClamp(ui.Point{X: from.X + dx, Y: from.Y + dy}, size.Peek())
			t.grab.Set(&p)
		case ui.PointerRelease, ui.PointerCancel:
			pressed = false
			g := t.grab.Peek()
			if g == nil {
				return
			}
			var v ui.Point
			if ev.Kind == ui.PointerRelease {
				moves.add(ev.Window)
				v = moves.speed()
			}
			sz := size.Peek()
			t.at.Set(a.traySettle(a.trayClamp(ui.Point{X: g.X + v.X*trayGlide, Y: g.Y + v.Y*trayGlide}, sz), sz))
			t.grab.Set(nil)
			to := ui.Untrack(func() ui.Point { return a.trayPoint(sz) })
			glide(x, to.X)
			glide(y, to.Y)
		}
	})
}

// glide は v をいまの速さで to へ向けて送り、trayGlide の時定数で減速して止める。
// 減衰が臨界のばねに、残りの距離を trayGlide で割った速さを与えると、行き過ぎずに速さが指数で減る。
func glide(v *ui.Animated, to float32) {
	d := to - v.Peek()
	if d == 0 {
		v.Stop()
		return
	}
	v.Animate(to, ui.Animation{Spring: ui.SpringOptions{
		Duration:  time.Duration(math.Round(2 * math.Pi * trayGlide * float64(time.Second))),
		Velocity:  d / trayGlide,
		Precision: 0.1,
	}})
}

type flickMove struct {
	at time.Time
	p  ui.Point
}

// flick はつかんで動かしたところの最近の動き。
type flick []flickMove

func (f *flick) add(p ui.Point) {
	now := time.Now()
	if n := len(*f); n > 0 && (*f)[n-1].p == p {
		return
	}
	*f = append(slices.DeleteFunc(*f, func(m flickMove) bool { return now.Sub(m.at) > 100*time.Millisecond }), flickMove{now, p})
}

// speed は最近 100ms の動きの速さ。離す前に 50ms 止めていたら 0。
func (f flick) speed() ui.Point {
	if len(f) < 2 || time.Since(f[len(f)-1].at) > 50*time.Millisecond {
		return ui.Point{}
	}
	first, last := f[0], f[len(f)-1]
	dt := float32(last.at.Sub(first.at).Seconds())
	if dt <= 0 {
		return ui.Point{}
	}
	return ui.Point{X: (last.p.X - first.p.X) / dt, Y: (last.p.Y - first.p.Y) / dt}
}

func (a *App) trayHeadRow(open bool) {
	t := a.tray
	ui.Row().Style(trayHeadRow).Children(func() {
		ui.Text(func() string { return countText(len(t.items.Get())) + " 件" }).Style(s.FontWeight(s.Medium), oneLine).ContentTransition(rollText)
		ui.Spacer()
		if open {
			trayIconButton(icChevD, "トレイを折りたたむ", func() { t.open.Set(false) })
		}
		trayIconButton(icClose, "トレイを閉じる", a.trayClear)
	})
}

func trayIconButton(icon *ui.SVG, tip string, fn func()) {
	ui.Box().Style(trayButton).Label(tip).Tooltip(tip).OnClick(fn).Children(func() { ui.Icon(icon).Style(s.FontSize(15)) })
}

// trayFanView は畳んだ形の束。押すと展開し、つかむと全件を渡す。
func (a *App) trayFanView() {
	t := a.tray
	ui.Box().Style(s.Grow(1), s.MinHeight(0)).Children(func() {
		ui.Box().Style(trayFanBox).Children(func() {
			fan := a.fan(t.items.Get, fanShape{w: trayCardW, h: trayCardH, radius: rSm, left: (trayFanW - trayCardW) / 2, top: trayFanTop, pivot: 1,
				spread: trayFanSpread, newest: true,
				shadow: s.Shadow(s.BoxShadow{Y: 2, Blur: 6, Color: s.RGBA(0, 0, 0, 0.3)}),
				motion: func(it *Item) s.Attr { return a.trayMotion(it, fanMotion) },
				tile:   trayKindTile})
			fan.Label("トレイを展開").Tooltip("トレイを展開").OnClick(func() { t.open.Set(true) })
			a.itemDrag(fan, t.items.Peek)
		})
	})
}

// trayGridView は展開した形の格子。マスはダブルクリックでビューアを開き、つかむとその 1 件を渡す。
func (a *App) trayGridView() {
	t := a.tray
	ui.ScrollView().Style(s.NoShrink(true), s.MaxHeight(trayRows*trayCell+(trayRows-1)*trayGap), s.Margin(0, 0, trayPad)).Children(func() {
		ui.Box().Style(trayGrid).Children(func() {
			ui.For(t.items.Get, func(it *Item) string { return it.ID }, func(it *Item) {
				el := ui.Box().Group().Style(trayTile, a.trayMotion(it, popIn)).
					Label(func() string { return titleOf(it.Data.Get()) }).
					OnPointer(func(ev ui.PointerEvent) {
						if ev.Kind == ui.PointerPress && ev.Button == 0 && ev.Clicks >= 2 {
							a.openViewer(it.ID)
						}
					})
				a.itemDrag(el, func() []*Item { return []*Item{it} })
				el.Children(func() {
					ui.Box().Style(trayClip).Children(func() {
						a.thumbPic(it, trayCell*2, nil, false, func() { trayKindTile(it) })
					})
					ui.Box().Style(trayDrop).Label("トレイから削除").Tooltip("トレイから削除").
						OnClick(func() { a.trayRemove([]*Item{it}) }).
						Children(func() { ui.Icon(icClose).Style(s.FontSize(10)) })
				})
			})
		})
	})
	ui.Spacer()
}

// trayKindTile はトレイの小さなカードの、サムネイルのない項目の札。種類の印だけを出す。
func trayKindTile(it *Item) {
	ui.Box().Style(fill, center, s.Background(cCard), s.TextColor(cMuted)).Children(func() {
		ui.DynamicOn(func() Kind { return kindOf(it.Data.Get()) }, func(k Kind) { ui.Icon(kindIcon(k)).Style(s.FontSize(24)) })
	})
}

// trayFootRow は移動のボタン。展開した形では上に線を引く。
func (a *App) trayFootRow(open bool) {
	pad := s.Padding(0, 6, 6)
	if open {
		pad = s.Of(s.Padding(6), s.BorderWidth(1, 0, 0), s.BorderColor(cLine))
	}
	dest := ui.NewMemo(a.trayDest)
	ui.Box().Style(s.NoShrink(true), pad).Children(func() {
		ui.Row().Style(trayMoveButton).
			Label(func() string { return dest.Get().label }).
			Disabled(func() bool { return !dest.Get().ok }).
			OnClick(func() {
				if d := dest.Peek(); d.ok {
					a.trayMove(d.folder)
				}
			}).
			Children(func() {
				ui.Icon(icMove).Style(s.FontSize(15), s.TextColor(cInk3), s.Disabled(s.TextColor(cFaint)))
				ui.Text(func() string { return dest.Get().label }).Style(oneLine, s.MinWidth(0))
			})
	})
}

// trayTaker は受け口。くぼんだ受け皿に束と同じ位置の点線の枠を置き、一覧のカードのドロップを受ける。
func (a *App) trayTaker() {
	t := a.tray
	box := ui.Box().Style(trayPage, s.Padding(10))
	box.OnDataDragOver(func(_ transfer.Offer, on bool) { t.hot.Set(on && a.dragging != nil) }).
		OnDataDrop(transfer.DropOptions{Formats: []transfer.Format{itemsFormat}}, func(d transfer.Drop) {
			t.hot.Set(false)
			if a.dragging == nil {
				return
			}
			t.taking.Set(false)
			a.trayAdd(a.droppedItems(d), false)
		})
	box.Children(func() {
		ui.Box().Style(trayRecess).Children(func() {
			ui.Box().Style(trayRecessHot, s.When(t.hot, s.Opacity(1)))
			ui.Box().Style(s.Width(trayCardW), s.Height(trayCardH)).Children(func() {
				sp := trayFanSpread[0]
				for _, d := range []float64{-1, 0, 1} {
					ui.Box().Style(trayFoldBox, s.Translate(float32(d*sp.x), 0), s.Rotate(d*sp.turn), s.When(t.hot, s.BorderColor(cAccent)))
				}
			})
		})
	})
}

// trayBar は操作の帯の幅をトレイに知らせる。帯を出しているあいだ bar の中で呼ぶ。
func (a *App) trayBar(bar ui.Element) {
	ui.Watch(func() float32 { return bar.Size().Get().Width }, func(w, _ float32) { a.tray.barW.Set(w) })
	ui.OnCleanup(func() { a.tray.barW.Set(0) })
}
