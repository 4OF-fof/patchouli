package main

import (
	"encoding/json"
	"math"
	"strconv"
	"strings"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"

	"github.com/4OF-fof/patchouli/sdk/go/core"
)

type flyKey struct {
	of gridOf
	id string
}

// restKey はビューアが項目を出している間のカードの鍵。前後へ送った項目がカードから飛ばないよう、flyKey と分ける。
type restKey struct {
	of gridOf
	id string
}

// markKey はカードに重ねる選択の枠とトレイの印の鍵。並べ直しで作り直したカードでも写真と一緒に前の位置から動くよう、写真の鍵と分けて持つ。
type markKey struct {
	of gridOf
	id string
}

type placed struct {
	it   *Item
	x, w float32
}

type jrow struct {
	key   string
	h     float32
	cells []placed
	pad   float32
}

func (r jrow) ids() []string {
	out := make([]string, len(r.cells))
	for i, c := range r.cells {
		out[i] = c.it.ID
	}
	return out
}

// justify は縦横比を保ったまま、行の高さが target に近くなるように詰め、左端を left から始める。最後の行は伸ばさない。
func justify(items []*Item, left, width, target float32) flow[jrow] {
	out := flow[jrow]{at: map[string]int{}}
	out.rows = append(out.rows, jrow{key: "top", pad: padGrid - gapGrid})
	if width < 80 {
		return out
	}
	var run []*Item
	var aspects []float32
	var sum float32
	flush := func(last bool) {
		if len(run) == 0 {
			return
		}
		gaps := float32(len(run)-1) * gapGrid
		h := (width - gaps) / sum
		if last && h > target*1.15 {
			h = target
		}
		h = float32(math.Round(float64(h)))
		var b strings.Builder
		row := jrow{h: h}
		x := float32(0)
		for i, it := range run {
			w := aspects[i] * h
			if !last && i == len(run)-1 {
				w = width - x
			}
			row.cells = append(row.cells, placed{it: it, x: left + x, w: w})
			out.at[it.ID] = len(out.rows)
			x += w + gapGrid
			b.WriteString(it.ID)
			b.WriteByte(',')
		}
		b.WriteString(strconv.Itoa(int(left)) + "," + strconv.Itoa(int(h)))
		row.key = b.String()
		out.rows = append(out.rows, row)
		run, aspects, sum = nil, nil, 0
	}
	for _, it := range items {
		asp := aspectOf(it.Data.Peek())
		run = append(run, it)
		aspects = append(aspects, asp)
		sum += asp
		if sum*target+float32(len(run)-1)*gapGrid >= width {
			flush(false)
		}
	}
	flush(true)
	out.rows = append(out.rows, jrow{key: "bottom", pad: padGrid})
	return out
}

// gridCard は格子で項目の上に並べるカード。
type gridCard interface{ cardID() string }

// gridRow は格子の 1 行。cards があればカードの行、head があれば分類のページの見出しの行、どちらもなければ項目の行。
type gridRow[C gridCard] struct {
	jrow
	left, w float32
	cards   []C
	head    *classifyHead
}

func (r gridRow[C]) ids() []string {
	if r.cards == nil {
		return r.jrow.ids()
	}
	out := make([]string, len(r.cards))
	for i, c := range r.cards {
		out[i] = c.cardID()
	}
	return out
}

// place はカードの行に view のカードを並べる。
func (r gridRow[C]) place(view func(C) ui.Element) {
	gap := r.left
	for _, c := range r.cards {
		view(c).Style(s.Margin(0, 0, cardGapY-gapGrid, gap), s.Width(r.w))
		gap = cardGapX
	}
}

// withCards は項目の並び items の上に、cards を幅のそろった列に並べた行を足す。left と width は justify に渡したものと同じ。
func withCards[C gridCard](cards []C, items flow[jrow], left, width float32) flow[gridRow[C]] {
	out := flow[gridRow[C]]{rows: []gridRow[C]{{jrow: items.rows[0]}}, at: map[string]int{}}
	n := max(1, int((width+cardGapX)/(cardMin+cardGapX)))
	w := (width - float32(n-1)*cardGapX) / float32(n)
	for i := 0; i < len(cards); i += n {
		part := cards[i:min(i+n, len(cards))]
		out.rows = append(out.rows, gridRow[C]{jrow: jrow{key: "card:" + part[0].cardID()}, left: left, w: w, cards: part})
	}
	for _, r := range items.rows[1:] {
		out.rows = append(out.rows, gridRow[C]{jrow: r})
	}
	for i, r := range out.rows {
		for _, id := range r.ids() {
			out.at[id] = i
		}
	}
	return out
}

var (
	cellBox = s.Of(s.Radius(rMd), s.Cursor(s.CursorPointer), s.NoShrink(true),
		s.Pressed(s.Scale(0.985)),
		ui.Animate(&ui.Transition{Animation: moveLift, Opacity: true, Pose: true}))
	mediaClip = s.Of(absFill, s.Radius(rMd), s.Overflow(s.Clip), s.Background(cCard))
	ring      = s.Of(s.Position(s.Absolute), s.Top(-3), s.Right(-3), s.Bottom(-3), s.Left(-3), s.Radius(rMd+3),
		s.BorderWidth(2), s.BorderColor(cAccent), s.Opacity(0), s.Scale(1.02),
		ui.Animate(&ui.Transition{Animation: moveLift, Opacity: true, Pose: true}))
	ringOn  = s.Of(s.Opacity(1), s.Scale(1))
	caption = s.Of(s.Position(s.Absolute), s.Left(0), s.Right(0), s.Bottom(0), s.Padding(22, 8, 6), s.Justify(s.End),
		ui.GradientFill(&ui.LinearGradient{Angle: 180, Stops: []ui.GradientStop{
			{Color: s.RGBA(0, 0, 0, 0), At: 0}, {Color: s.RGBA(0, 0, 0, 0.66), At: 1},
		}}),
		s.Opacity(0), s.GroupHover(s.Opacity(1)),
		ui.Animate(&ui.Transition{Animation: fadeQuick, Opacity: true}))
	captionText = s.Of(s.FontSize(fsMeta), s.TextColor(s.RGB(255, 255, 255)), oneLine)
	badge       = s.Of(s.Position(s.Absolute), s.Top(6), s.Right(6), s.Height(20), s.Padding(0, 6), s.Gap(4), rowC,
		s.Radius(rSm), s.Background(s.RGBA(10, 10, 12, 0.62)), s.FontSize(fsTiny), s.FontWeight(s.Bold),
		s.TextColor(s.RGB(255, 255, 255)))
	tile = s.Of(fill, s.Padding(12), s.Gap(6), s.Justify(s.End), s.Background(cCard))
)

func (a *App) cellFly(id string) *ui.Transition {
	return &ui.Transition{Animation: moveFly, Match: flyKey{a.orderOf.Peek(), id}, Fly: true}
}

// cardFly はカードの動き。並べ直したカードは一覧の枠の中を前の位置から動き、lift のあいだにビューアと行き来するカードは枠の外へ浮いて飛ぶ。
// free はビューアが項目を出していない間か。
func (a *App) cardFly(id string, free func() bool, lift *ui.Signal[bool]) s.Attr {
	of := a.orderOf.Peek()
	fly := ui.Animate(a.cellFly(id))
	move := ui.Animate(&ui.Transition{Animation: moveFly, Match: flyKey{of, id}})
	rest := ui.Animate(&ui.Transition{Animation: moveFly, Match: restKey{of, id}})
	return s.Dynamic(func() s.Attr {
		switch {
		case !free():
			return rest
		case lift.Get():
			return fly
		}
		return move
	})
}

// lifter は作ったばかりのカードを集め、並べ直しの動きが始まったあとにまとめて lift にする関数を返す。
func (a *App) lifter() func(*ui.Signal[bool]) {
	var made []*ui.Signal[bool]
	return func(lift *ui.Signal[bool]) {
		made = append(made, lift)
		if len(made) == 1 {
			a.ctx.After(16*time.Millisecond, func() {
				for _, l := range made {
					l.Set(true)
				}
				made = nil
			})
		}
	}
}

// itemsFormat はほかのアプリも受ける決まり。形は docs/voile/features.md の「ドラッグで渡すデータ」。
const itemsFormat transfer.Format = "application/vnd.patchouli.items+json"

type dragItems struct {
	Items []dragItem `json:"items"`
}

type dragItem struct {
	Library string `json:"library"`
	ID      string `json:"id"`
	Path    string `json:"path,omitempty"`
}

var marquee = s.Of(s.Position(s.Absolute), s.Radius(rSm), s.BorderWidth(1), s.BorderColor(cAccent), s.Background(cAccentSoft))

func (a *App) grid(of gridOf, live func() bool) {
	wrap := ui.Column().Style(paneStill)
	lib := a.lib(of.where.Lib)
	cards := ui.NewMemoFunc(func() []folderCard {
		if lib == nil || !of.nest {
			return nil
		}
		return folderCards(lib, of)
	}, nil)
	lay := whileLive(live, func() flow[folderLine] {
		if lib != nil {
			lib.Shapes.Get()
		}
		at := a.paneBox()
		width := at.width - 2*padGrid - wScrollbar
		target := float32(a.rowHeight.Get())
		var l flow[folderLine]
		if of.where.Kind == PlaceClassify && lib != nil {
			l = a.classifyFlow(lib, a.order.Get(), at.left, width, target)
		} else {
			l = withCards(cards.Get(), justify(a.order.Get(), at.left, width, target), at.left, width)
		}
		l.where = of.where
		return l
	})
	rows := func() []folderLine { return lay.Get().rows }

	ask, lift := a.thumbAsker(), a.lifter()
	folders := map[string]ui.Element{}
	a.folderEls = folders

	box := ui.NewSignal(ui.Rect{})
	var start ui.Point
	var base picks
	pressing, swept := false, false
	wrap.OnPointer(func(ev ui.PointerEvent) {
		switch ev.Kind {
		case ui.PointerPress:
			if ev.Button != 0 {
				return
			}
			pressing, swept, start = true, false, ev.Window
			base = picks{}
			if ev.Mods&(ui.Cmd|ui.Shift) != 0 {
				for k := range a.picks.Peek() {
					base[k] = true
				}
			}
		case ui.PointerMove:
			if !pressing {
				return
			}
			r := ui.Rect{X: min(start.X, ev.Window.X), Y: min(start.Y, ev.Window.Y), W: abs32(ev.Window.X - start.X), H: abs32(ev.Window.Y - start.Y)}
			if !swept && r.W < 4 && r.H < 4 {
				return
			}
			swept = true
			lx, ly, _ := wrap.WindowToLocal(r.X, r.Y)
			box.Set(ui.Rect{X: lx, Y: ly, W: r.W, H: r.H})
			a.sweep(r, base)
		case ui.PointerRelease, ui.PointerCancel:
			pressing = false
			box.Set(ui.Rect{})
		}
	})
	wrap.OnPointerMove(func(x, y float32) { a.menuAt.X, a.menuAt.Y = wrap.LocalToWindow(x, y) })
	wrap.Focusable().FocusRing(false).
		OnClick(func() {
			if !swept {
				a.pickOne("")
			}
		}).
		ContextMenu(a.blankMenu).
		Children(func() {
			list := ui.List(rows, func(r folderLine) string { return r.key }, func(r folderLine, _ ui.ListRow) {
				if r.pad > 0 {
					ui.Box().Style(s.Height(r.pad))
					return
				}
				if r.head != nil {
					a.classifyHeadView(r.head, r.left, r.w)
					return
				}
				r.place(func(c folderCard) ui.Element {
					folders[c.F.ID] = a.folderCardView(of, c, ask)
					return folders[c.F.ID]
				})
				end := float32(0)
				for _, p := range r.cells {
					a.cell(p, p.x-end, r.h, ask, lift)
					end = p.x + p.w
				}
			}).Style(s.Grow(1), s.Gap(gapGrid)).RowStyle(s.Of(flowLine, s.Padding(0, padGrid))).EstimatedRowHeight(rowTarget)
			a.scrollTo = func(id string) {
				if i, ok := lay.Peek().at[id]; ok {
					list.ScrollTo(i, 0, moveOpen)
				}
			}
			a.scrollBy = list.ScrollBy
			flowRows(list, lay, func(id string) ui.Element {
				if el, ok := folders[id]; ok {
					return el
				}
				return a.cellEls[id]
			})
			ui.Show(func() bool { return box.Get().W > 0 || box.Get().H > 0 }, func() {
				ui.Box().Style(marquee, s.Dynamic(func() s.Attr {
					r := box.Get()
					return s.Of(s.Left(r.X), s.Top(r.Y), s.Width(r.W), s.Height(r.H))
				}))
			})
		})
	a.gridEl = wrap
	a.gridKeys = func(ev ui.KeyEvent) bool { return a.classifyKey(ev) || a.gridKey(ev, lay.Peek()) }
	a.focusGrid()
}

// listKeys は一覧と右の列を包む行が受けたキーを一覧に渡す。右の列や操作の帯を押すとフォーカスはその行に移るので、そこでも矢印などを一覧に効かせる。
// 入力欄が使わなかったキー（1 行の欄の ↑ ↓ など）は渡さない。
func (a *App) listKeys(ev ui.KeyEvent) bool {
	if !a.gridEl.Valid() || a.gridKeys == nil || a.ctx.FocusTakesText() {
		return false
	}
	return a.gridKeys(ev)
}

// focusGrid は一覧にフォーカスを移す。条件の候補を出しているあいだは、選ぶたびに一覧が入れ替わっても候補に残す。
func (a *App) focusGrid() {
	a.ctx.After(16*time.Millisecond, func() {
		if a.gridEl.Valid() && a.choosing == 0 && a.viewer.Peek() == "" && !a.ctx.FocusTakesText() {
			a.gridEl.Focus()
		}
	})
}

func abs32(v float32) float32 { return float32(math.Abs(float64(v))) }

// sweep は囲んだ範囲 r（ウィンドウの座標）に重なるセルを base に足して選ぶ。表示されているセルだけが対象になる。
func (a *App) sweep(r ui.Rect, base picks) {
	p := make(picks, len(base))
	for k := range base {
		p[k] = true
	}
	lead := ""
	for _, it := range a.order.Peek() {
		el, ok := a.cellEls[it.ID]
		if !ok || !el.Valid() {
			continue
		}
		b := el.Bounds()
		if b.X < r.X+r.W && r.X < b.X+b.W && b.Y < r.Y+r.H && r.Y < b.Y+b.H {
			p[it.ID] = true
			lead = it.ID
		}
	}
	a.picks.Set(p)
	if lead != "" {
		a.selected.Set(lead)
		a.anchor = lead
	}
}

// dragData は一覧のカードをつかんだときに渡すもの。選んでいるカードならまとめて渡し、トレイの受け口を出す。
func (a *App) dragData(it *Item) transfer.Data {
	items := []*Item{it}
	if a.picked(it.ID) {
		items = a.pickedItems()
	}
	d := a.itemsData(items)
	a.trayTake(liveItems(items))
	return d
}

// itemsData は items をドラッグで渡す形にする。ファイルと並べて項目の JSON を載せる。
func (a *App) itemsData(items []*Item) transfer.Data {
	items = liveItems(items)
	if len(items) == 0 {
		return transfer.Data{}
	}
	var parts []transfer.Item
	if paths := a.filePaths(items); len(paths) > 0 {
		if d, err := transfer.FileData(paths...); err == nil {
			parts = d.Items()
		}
	}
	entries := make([]dragItem, len(items))
	for i, it := range items {
		entries[i] = dragItem{Library: it.Lib, ID: it.ID}
		if d := it.Data.Peek(); !d.Note {
			entries[i].Path = d.FilePath
		}
	}
	b, _ := json.Marshal(dragItems{Items: entries})
	parts = append(parts, transfer.NewItem(transfer.Bytes(itemsFormat, b)))
	a.dragging = items
	return transfer.New(parts...)
}

// 一覧の端から 32 の帯の中は myGo が送る。その外の帯に乗せているあいだは dragScroller が dragScrollFrom から dragScrollRamp 秒で dragScrollTo（DIP/秒）まで速めて送る
const (
	dragScrollFrom = 1000
	dragScrollTo   = 5000
	dragScrollRamp = 1.5
)

// dragScroller は el に項目のドラッグを乗せているあいだ一覧を dir（上は -1、下は 1）へ送り続ける。
// 一覧の外ではドラッグの位置が届かないため、el を項目のドロップ先にして乗ったことを知る。落とされたものは捨てる。
func (a *App) dragScroller(el ui.Element, dir float32) {
	var held time.Duration
	loop := ui.OnFrame(func(f ui.Frame) bool {
		held += f.Delta
		speed := dragScrollFrom + (dragScrollTo-dragScrollFrom)*min(float32(held.Seconds()/dragScrollRamp), 1)
		dy := dir * speed * float32(min(f.Delta, 50*time.Millisecond).Seconds())
		return dy == 0 || a.scrollBy(dy)
	})
	loop.Stop()
	el.OnDataDrop(transfer.DropOptions{Formats: []transfer.Format{itemsFormat}}, func(transfer.Drop) {}).
		OnDataDragOver(func(_ transfer.Offer, on bool) {
			held = 0
			if on {
				loop.Start()
			} else {
				loop.Stop()
			}
		})
}

func liveItems(items []*Item) []*Item {
	var out []*Item
	for _, it := range items {
		if !it.Trashed {
			out = append(out, it)
		}
	}
	return out
}

// cell は一覧のカード。gap は左の部品との間。前から出ていた項目は cardFly で前の位置から動き、あとから加わった項目はその場に透明度で出る。
func (a *App) cell(p placed, gap, h float32, ask func(*Item), lifts func(*ui.Signal[bool])) {
	it := p.it
	lift := ui.NewSignal(a.returning == it.ID)
	lifts(lift)
	on := func() bool { return a.picks.Get()[it.ID] }
	hovered := ui.NewSignal(false)
	enter := s.Enter(s.Opacity(0))
	if a.cellEls[it.ID].Valid() {
		enter = s.Of()
	}
	el := ui.Box().Group().Style(cellBox, enter, s.Margin(0, 0, 0, gap), s.Width(p.w), s.Height(h)).
		Label(func() string { return titleOf(it.Data.Get()) }).
		OnPointer(func(ev ui.PointerEvent) {
			if ev.Kind != ui.PointerPress || ev.Button != 0 {
				return
			}
			switch {
			case ev.Mods&ui.Shift != 0:
				a.pickRange(it.ID, ev.Mods&ui.Cmd != 0)
			case ev.Mods&ui.Cmd != 0:
				a.togglePick(it.ID)
			case !a.picked(it.ID):
				a.pickOne(it.ID)
			default:
				a.selected.Set(it.ID)
			}
			if a.gridEl.Valid() {
				a.gridEl.Focus()
			}
			if ev.Clicks >= 2 && ev.Mods&(ui.Shift|ui.Cmd) == 0 {
				a.openViewer(it.ID)
			}
		}).
		OnClick(func() {
			if a.ctx.Modifiers()&(ui.Shift|ui.Cmd) == 0 && a.pickCount() > 1 {
				a.pickOne(it.ID)
			}
		}).
		ContextMenu(func(m *ui.Menu) {
			if !a.picked(it.ID) {
				a.pickOne(it.ID)
			}
			a.itemMenu(m)
		}).
		OnHover(hovered.Set)
	a.cellEls[it.ID] = el
	ui.OnCleanup(func() {
		if a.cellEls[it.ID] == el {
			delete(a.cellEls, it.ID)
		}
	})
	if !it.Trashed {
		el.DragDataFrom(func() transfer.Data { return a.dragData(it) }, transfer.DragOptions{
			Operations: transfer.Copy,
			Done:       func(transfer.Result) { a.dragEnd() },
		})
	}
	el.Children(func() {
		ui.Show(func() bool { return a.viewer.Get() != it.ID }, func() {
			ui.Box().Style(mediaClip, a.cardFly(it.ID, a.cardsFly.Get, lift), s.Enter(s.Opacity(0)), s.Exit(s.Opacity(0))).
				Children(func() {
					shown := a.thumbView(it, max(p.w, h), ask)
					track := a.hoverPlay(it, hovered)
					a.cellBadge(it)
					nameBand(it, shown, on)
					track()
				})
		})
		ui.Box().Style(absFill, ui.Animate(&ui.Transition{Animation: moveFly, Match: markKey{a.orderOf.Peek(), it.ID}})).Children(func() {
			if !it.Trashed {
				a.trayCard(it)
			}
			ui.Box().Style(ring, s.When(on, ringOn))
		})
	})
}

// nameBand はカードの下に重ねる名前の帯。ホバーと、on のあいだ出す。札には名前が書いてあるので、サムネイルが出ているときだけ出す。
func nameBand(it *Item, shown, on func() bool) {
	ui.Show(shown, func() {
		ui.Column().Style(caption, s.When(on, s.Opacity(1))).Children(func() {
			ui.Text(func() string { return titleOf(it.Data.Get()) }).Style(captionText)
		})
	})
}

// thumbAsker はサムネイルのない項目を少しのあいだ集め、まとめて作るよう頼む関数を返す。
func (a *App) thumbAsker() func(*Item) {
	var want []string
	var flush func()
	return func(it *Item) {
		want = append(want, it.ID)
		if flush == nil {
			lib := it.Lib
			flush = a.ctx.After(120*time.Millisecond, func() {
				a.requestWork(lib, want, "normal")
				want, flush = nil, nil
			})
		}
	}
}

// thumbView はサムネイルを読み、届いたら出す。まだなければ種類の札を出し、コアに生成を頼む。返すのはサムネイルが出ているか。
func (a *App) thumbView(it *Item, side float32, ask func(*Item)) (shown func() bool) {
	return a.thumbPic(it, side, ask, false, func() { a.tile(it) })
}

// thumbPic はサムネイルを長い辺が side の枠に合う大きさで読んで出し、読めるまでは none を出す。contain なら項目の指定によらず全体を収める。
func (a *App) thumbPic(it *Item, side float32, ask func(*Item), contain bool, none func()) (shown func() bool) {
	src := ui.NewMemo(func() string { return a.thumbSource(it, it.Data.Get()) })
	c := ui.Current()
	px := thumbSide(c, side)
	near, enough := a.nearThumb(src.Peek(), px)
	pics := newPictures(c, near)
	ui.Watch(src.Get, func(path, prev string) {
		if path == "" {
			d := it.Data.Peek()
			if ask != nil && !d.Note && !it.Trashed && !thumbFailed[it.Lib+"/"+it.ID] {
				ask(it)
			}
			return
		}
		if prev == "" && enough {
			return
		}
		pics.add(a.thumbs.Load(path, px, a.post, pics.add))
	})
	fits := func() ui.Fit {
		if contain {
			return ui.Contain
		}
		return cardFit(it.Data.Get())
	}
	ui.Show(pics.shown, func() {
		ui.DynamicOn(fits, func(fit ui.Fit) {
			ui.Box().Style(fill, picIn).Children(func() { pics.view(func(*ui.Bitmap) ui.Fit { return fit }) })
		})
	}, none)
	return pics.shown
}

// cardFit はカードでのサムネイルの収め方。大きさのわからない画像はカードの縦横比と合わないので、切らずに全体を出す。
func cardFit(d core.Item) ui.Fit {
	if d.Fit == "contain" || kindOf(d) == KindImage && d.Width == 0 {
		return ui.Contain
	}
	return ui.Cover
}

func kindIcon(k Kind) *ui.SVG {
	switch k {
	case KindImage:
		return icImage
	case KindVideo:
		return icVideo
	case KindAudio:
		return icAudio
	case KindNote:
		return icNote
	case KindFolder:
		return icFolder
	}
	return icFile
}

// tile はサムネイルのない項目の札。種類の印・拡張子・名前を置く。ノートは本文の抜粋を出す。
func (a *App) tile(it *Item) {
	ui.Column().Style(tile).Children(func() {
		ui.Dynamic(func() {
			d := it.Data.Get()
			k := kindOf(d)
			ui.Icon(kindIcon(k)).Style(s.AlignSelf(s.Start), s.FontSize(20), s.TextColor(cMuted))
			if k == KindNote && d.Excerpt != "" {
				ui.Column().Style(s.Grow(1), s.Basis(0), s.MinHeight(0), s.Overflow(s.Clip)).Children(func() {
					ui.Text(d.Excerpt).Style(s.NoShrink(true), s.FontSize(fsMeta), s.TextColor(cInk3), s.LineHeight(1.5))
				})
			} else {
				ui.Spacer()
			}
			if k != KindNote && d.Ext != "" {
				ui.Text(strings.ToUpper(d.Ext)).Style(s.FontSize(fsTiny), s.FontWeight(s.Bold), s.LetterSpacing(0.6), s.TextColor(cFaint))
			}
			ui.Text(d.Name).Style(s.NoShrink(true), s.FontSize(fsMeta), s.FontWeight(s.Medium), s.TextColor(cInk2), s.MaxLines(2), s.LineHeight(1.35))
		})
	})
}

func (a *App) cellBadge(it *Item) {
	ui.DynamicOn(func() Kind { return kindOf(it.Data.Get()) }, func(k Kind) {
		switch k {
		case KindVideo:
			ui.Row().Style(badge).Children(func() { ui.Icon(icPlay).Style(s.FontSize(10)) })
		case KindAudio:
			ui.Row().Style(badge).Children(func() { ui.Icon(icAudio).Style(s.FontSize(11)) })
		case KindImage:
			if isGIF(it.Data.Peek()) {
				ui.Row().Style(badge).Children(func() { ui.Text("GIF") })
			}
		}
	})
}

// gridKey は矢印で選択を動かし、Space と Enter でビューアを開く。Shift 付きの矢印で範囲を選ぶ。
func (a *App) gridKey(ev ui.KeyEvent, lay flow[folderLine]) bool {
	if ev.Mods&ui.Alt != 0 {
		return false
	}
	if a.itemKey(ev) {
		return true
	}
	if ev.Key == ui.KeyX && ev.Mods&(ui.Cmd|ui.Shift) == ui.Cmd {
		return a.trayToggle(a.targets())
	}
	if ev.Key == ui.KeyI && ev.Mods == 0 {
		a.toggleDetail()
		return true
	}
	shown := a.order.Peek()
	if len(shown) == 0 {
		return false
	}
	cur := a.selected.Peek()
	idx := -1
	for i, it := range shown {
		if it.ID == cur {
			idx = i
			break
		}
	}
	shift := ev.Mods&ui.Shift != 0
	pick := func(id string) {
		if shift {
			if a.anchor == "" {
				a.anchor = cur
			}
			a.pickRange(id, false)
		} else {
			a.pickOne(id)
		}
		a.scrollTo(id)
	}
	move := func(i int) { pick(shown[max(0, min(i, len(shown)-1))].ID) }
	back, next := idx-1, idx+1
	if idx < 0 && a.gap >= 0 {
		back, next = a.gap-1, a.gap
	}
	switch ev.Key {
	case ui.KeySpace:
		if cur != "" {
			a.openViewer(cur)
		}
		return true
	case ui.KeyEnter:
		it := a.item(cur)
		switch {
		case it == nil:
		case ev.Mods&ui.Cmd != 0:
			if !it.Trashed {
				openDefault(it.Data.Peek().FilePath)
			}
		case ev.Mods&ui.Shift != 0 && !it.Trashed:
			a.openWindow(it)
		default:
			a.openViewer(cur)
		}
		return true
	case ui.KeyLeft:
		move(back)
		return true
	case ui.KeyRight:
		move(next)
		return true
	case ui.KeyHome:
		move(0)
		return true
	case ui.KeyEnd:
		move(len(shown) - 1)
		return true
	case ui.KeyUp, ui.KeyDown:
		if idx < 0 {
			move(next)
			return true
		}
		r := lay.at[cur]
		row := lay.rows[r]
		var cx float32
		for _, p := range row.cells {
			if p.it.ID == cur {
				cx = p.x + p.w/2
			}
		}
		step := 1
		if ev.Key == ui.KeyUp {
			step = -1
		}
		next := r + step
		for next >= 0 && next < len(lay.rows) && lay.rows[next].head != nil {
			next += step
		}
		if next < 0 || next >= len(lay.rows) || len(lay.rows[next].cells) == 0 {
			return true
		}
		best, dist := "", float32(math.MaxFloat32)
		for _, p := range lay.rows[next].cells {
			if d := float32(math.Abs(float64(p.x + p.w/2 - cx))); d < dist {
				best, dist = p.it.ID, d
			}
		}
		pick(best)
		return true
	case ui.KeyA:
		if ev.Mods&ui.Cmd != 0 {
			a.pickAll()
			return true
		}
	case ui.KeyV:
		if ev.Mods&ui.Cmd != 0 {
			a.paste()
			return true
		}
	case ui.KeyEscape:
		if cur != "" || a.pickCount() > 0 {
			a.pickOne("")
			return true
		}
		if a.query.Peek() != "" {
			a.query.Set("")
			return true
		}
	}
	return false
}

// itemKey は選んでいる項目への操作のキー。一覧とビューアのどちらでも使う。
func (a *App) itemKey(ev ui.KeyEvent) bool {
	items := a.targets()
	if len(items) == 0 {
		return false
	}
	plain := ev.Mods&(ui.Cmd|ui.Alt|ui.Shift) == 0
	trashed := items[0].Trashed
	switch {
	case ev.Key == ui.KeyDelete || ev.Key == ui.KeyBackspace && ev.Mods&ui.Cmd != 0:
		if trashed {
			a.askPurge(items[0].Lib, items)
		} else {
			a.deleteItems(items)
		}
		return true
	case trashed:
		return false
	case ev.Key == ui.KeyF2 && plain:
		a.openRename(items)
		return true
	case ev.Key == ui.KeyT && plain:
		a.openTags()
		return true
	case ev.Key == ui.KeyM && plain:
		a.openMove(items)
		return true
	case ev.Key == ui.KeyC && ev.Mods&ui.Cmd != 0:
		a.copyFiles(items)
		return true
	}
	return false
}
