package main

import (
	"math"
	"strconv"
	"strings"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"
)

type flyKey struct{ id string }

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

type layout struct {
	rows []jrow
	at   map[string]int
}

// justify は縦横比を保ったまま、行の高さが target に近くなるように詰める。最後の行は伸ばさない。
func justify(items []*Item, width, target float32) layout {
	out := layout{at: map[string]int{}}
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
			row.cells = append(row.cells, placed{it: it, x: x, w: w})
			out.at[it.ID] = len(out.rows)
			x += w + gapGrid
			b.WriteString(it.ID)
			b.WriteByte(',')
		}
		b.WriteString(strconv.Itoa(int(h)))
		row.key = b.String()
		out.rows = append(out.rows, row)
		run, aspects, sum = nil, nil, 0
	}
	for _, it := range items {
		asp := aspectOf(it.Data.Get())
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

var (
	cellBox = s.Of(s.Radius(rMd), s.Cursor(s.CursorPointer), s.NoShrink(true),
		s.Pressed(s.Scale(0.985)),
		ui.Animate(&ui.Transition{Animation: springLift, Pose: true}))
	mediaClip = s.Of(absFill, s.Radius(rMd), s.Overflow(s.Clip), s.Background(cCard))
	ring      = s.Of(s.Position(s.Absolute), s.Top(-3), s.Right(-3), s.Bottom(-3), s.Left(-3), s.Radius(rMd+3),
		s.BorderWidth(2), s.BorderColor(cAccent), s.Opacity(0), s.Scale(1.02),
		ui.Animate(&ui.Transition{Animation: springLift, Opacity: true, Pose: true}))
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
	picIn = s.Of(ui.Animate(&ui.Transition{Animation: springSoft, Opacity: true}), s.Enter(s.Opacity(0)))
	tile  = s.Of(fill, s.Padding(12), s.Gap(6), s.Justify(s.End), s.Background(cCard))
)

func cellFly(id string) *ui.Transition {
	return &ui.Transition{Animation: springFly, Match: flyKey{id}, Fly: true}
}

func (a *App) grid() {
	sel := ui.NewSelector[string](a.selected)
	wrap := ui.Column().Style(absFill)
	size := wrap.Size()
	lay := ui.NewMemoFunc(func() layout {
		return justify(a.order.Get(), size.Get().Width-2*padGrid-6, float32(a.rowHeight.Get()))
	}, nil)
	rows := func() []jrow { return lay.Get().rows }

	var want []string
	var flush func()
	ask := func(it *Item) {
		want = append(want, it.ID)
		if flush == nil {
			lib := it.Lib
			flush = a.ctx.After(120*time.Millisecond, func() {
				a.requestWork(lib, want, "normal")
				want, flush = nil, nil
			})
		}
	}

	wrap.Focusable().FocusRing(false).OnKey(func(ev ui.KeyEvent) bool { return a.gridKey(ev, lay.Peek()) }).
		OnClick(func() { a.selected.Set("") }).
		Children(func() {
			list := ui.List(rows, func(r jrow) string { return r.key }, func(r jrow, _ ui.ListRow) {
				if r.pad > 0 {
					ui.Box().Style(s.Height(r.pad))
					return
				}
				ui.Box().Style(s.Height(r.h), s.Width(s.Fill)).Children(func() {
					for _, p := range r.cells {
						a.cell(p, r.h, sel, ask)
					}
				})
			}).Style(s.Grow(1), s.Gap(gapGrid)).RowStyle(s.Padding(0, padGrid)).EstimatedRowHeight(rowTarget)
			a.scrollTo = func(id string) {
				if i, ok := lay.Peek().at[id]; ok {
					list.ScrollTo(i, 0, springGlide)
				}
			}
		})
	a.gridEl = wrap
	a.ctx.After(16*time.Millisecond, func() {
		if wrap.Valid() && a.viewer.Peek() == "" {
			wrap.Focus()
		}
	})
}

func (a *App) cell(p placed, h float32, sel *ui.Selector[string], ask func(*Item)) {
	it := p.it
	on := func() bool { return sel.Is(it.ID) }
	el := ui.Box().Group().Style(cellBox, s.Position(s.Absolute), s.Left(p.x), s.Top(0), s.Width(p.w), s.Height(h)).
		Label(func() string { return titleOf(it.Data.Get()) }).
		OnPointer(func(ev ui.PointerEvent) {
			if ev.Kind != ui.PointerPress || ev.Button != 0 {
				return
			}
			a.selected.Set(it.ID)
			if a.gridEl.Valid() {
				a.gridEl.Focus()
			}
			if ev.Clicks >= 2 {
				a.openViewer(it.ID)
			}
		}).
		OnClick(func() {})
	el.DragDataFrom(func() transfer.Data {
		d := it.Data.Peek()
		if d.FilePath == "" || it.Trashed {
			return transfer.Data{}
		}
		data, err := transfer.FileData(d.FilePath)
		if err != nil {
			return transfer.Data{}
		}
		return data
	})
	el.Children(func() {
		ui.Show(func() bool { return a.viewer.Get() != it.ID }, func() {
			ui.Box().Style(mediaClip, ui.Animate(cellFly(it.ID)), s.Enter(s.Opacity(0)), s.Exit(s.Opacity(0))).
				Children(func() {
					a.thumbView(it, h, ask)
					a.cellBadge(it)
					ui.Column().Style(caption, s.When(on, s.Opacity(1))).Children(func() {
						ui.Text(func() string { return titleOf(it.Data.Get()) }).Style(captionText)
					})
				})
		})
		ui.Box().Style(ring, s.When(on, ringOn))
	})
}

// thumbView はサムネイルを読み、届いたら出す。まだなければ種類の札を出し、コアに生成を頼む。
func (a *App) thumbView(it *Item, h float32, ask func(*Item)) {
	side := int(min(max(h*2, 240), 720))
	src := ui.NewMemo(func() string { return a.thumbSource(it, it.Data.Get()) })
	pic := ui.NewSignal[ui.ImageSource](nil)
	ready := ui.NewSignal(false)
	ui.Watch(src.Get, func(path, _ string) {
		if path == "" {
			d := it.Data.Peek()
			if !d.Note && !it.Trashed && !thumbFailed[it.Lib+"/"+it.ID] {
				ask(it)
			}
			return
		}
		a.thumbs.Load(path, side, a.post, func(b *ui.Bitmap) {
			if b != nil {
				pic.Set(b)
				ready.Set(true)
			}
		})
	})
	contain := func() bool { return it.Data.Get().Fit == "contain" }
	ui.Show(ready, func() {
		ui.DynamicOn(contain, func(c bool) {
			fit := ui.Cover
			if c {
				fit = ui.Contain
			}
			ui.Image(pic.Get).Fit(fit).Style(fill, picIn).ContentTransition(ui.ContentTransition{Animation: fadeQuick})
		})
	}, func() {
		a.tile(it)
	})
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
	}
	return icFile
}

// tile はサムネイルのない項目の札。種類の印・拡張子・名前を置く。ノートは本文の抜粋を出す。
func (a *App) tile(it *Item) {
	ui.Column().Style(tile).Children(func() {
		ui.Dynamic(func() {
			d := it.Data.Get()
			k := kindOf(d)
			ui.Icon(kindIcon(k)).Style(s.FontSize(20), s.TextColor(cMuted))
			if k == KindNote && d.Excerpt != "" {
				ui.Text(d.Excerpt).Style(s.Grow(1), s.FontSize(fsMeta), s.TextColor(cInk3), s.LineHeight(1.5), s.Overflow(s.Clip))
			} else {
				ui.Spacer()
			}
			if k != KindNote && d.Ext != "" {
				ui.Text(strings.ToUpper(d.Ext)).Style(s.FontSize(fsTiny), s.FontWeight(s.Bold), s.LetterSpacing(0.6), s.TextColor(cFaint))
			}
			ui.Text(d.Name).Style(s.FontSize(fsMeta), s.FontWeight(s.Medium), s.TextColor(cInk2), s.MaxLines(2), s.LineHeight(1.35))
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
			if strings.EqualFold(it.Data.Peek().Ext, "gif") {
				ui.Row().Style(badge).Children(func() { ui.Text("GIF") })
			}
		}
	})
}

// gridKey は矢印で選択を動かし、Space と Enter でビューアを開く。
func (a *App) gridKey(ev ui.KeyEvent, lay layout) bool {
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
	move := func(i int) {
		i = max(0, min(i, len(shown)-1))
		a.selected.Set(shown[i].ID)
		a.scrollTo(shown[i].ID)
	}
	switch ev.Key {
	case ui.KeySpace, ui.KeyEnter:
		if cur != "" {
			a.openViewer(cur)
		}
		return true
	case ui.KeyLeft:
		move(idx - 1)
		return true
	case ui.KeyRight:
		move(idx + 1)
		return true
	case ui.KeyHome:
		move(0)
		return true
	case ui.KeyEnd:
		move(len(shown) - 1)
		return true
	case ui.KeyUp, ui.KeyDown:
		if idx < 0 {
			move(0)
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
		if next < 0 || next >= len(lay.rows) || lay.rows[next].pad > 0 {
			return true
		}
		best, dist := "", float32(math.MaxFloat32)
		for _, p := range lay.rows[next].cells {
			if d := float32(math.Abs(float64(p.x + p.w/2 - cx))); d < dist {
				best, dist = p.it.ID, d
			}
		}
		a.selected.Set(best)
		a.scrollTo(best)
		return true
	case ui.KeyEscape:
		if cur != "" {
			a.selected.Set("")
			return true
		}
		if a.query.Peek() != "" {
			a.query.Set("")
			return true
		}
	}
	return false
}
