package main

import (
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/egoist/mygo"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"voile/internal/core"
)

// crossMethod はライブラリをまたぐ検索の口。コアにまだないので、hello の methods にあるときだけ呼ぶ。
const crossMethod = "libraries.search"

type crossPhase int

const (
	crossIdle crossPhase = iota
	crossSearching
	crossDone
	crossUnsupported
	crossFailed
)

type crossState struct {
	open     *ui.Signal[bool]
	query    *ui.Signal[string]
	hits     *ui.Signal[[]*Item]
	phase    *ui.Signal[crossPhase]
	sel      *ui.Signal[*Item]
	problem  string
	searched string
	seq      int
	gen      int
	field    *ui.TextInputElement
	gridEl   ui.Element
	scrollTo func(it *Item)
}

func newCrossState() *crossState {
	return &crossState{
		open:     ui.NewSignal(false),
		query:    ui.NewSignal(""),
		hits:     ui.NewSignalFunc[[]*Item](nil, slices.Equal),
		phase:    ui.NewSignal(crossIdle),
		sel:      ui.NewSignal[*Item](nil),
		scrollTo: func(*Item) {},
	}
}

// revealReq はライブラリを切り替えたあと、一覧が届いたら選ぶ項目。view ならビューアで開く。
type revealReq struct {
	lib, id string
	view    bool
}

type crossCount struct {
	info core.Library
	n    int
}

var (
	crossBar   = s.Of(rowC, s.Height(56), s.NoShrink(true), s.Gap(8), s.BorderWidth(0, 0, 1, 0), s.BorderColor(cLine))
	crossClose = s.Of(rowC, s.Height(hControl), s.Padding(0, 10), s.Radius(rMd), s.NoShrink(true), s.FontSize(fsControl),
		s.TextColor(cInk2), s.Cursor(s.CursorPointer), s.Hover(s.Background(cHover), s.TextColor(cInk)), s.Pressed(s.Scale(0.97)))
	crossPill = s.Of(s.Position(s.Absolute), s.Top(6), s.Left(6), s.Height(20), s.Padding(0, 7), s.Gap(5), rowC,
		s.Radius(rSm), s.Background(s.RGBA(10, 10, 12, 0.62)), s.FontSize(fsTiny), s.TextColor(s.RGB(255, 255, 255)), oneLine)
	crossLibs = s.Of(s.Width(360), s.Margin(14, 0, 0), s.Padding(6, 0), s.Radius(rLg), s.BorderWidth(1), s.BorderColor(cLine))
	crossLib  = s.Of(rowC, s.Height(30), s.Gap(10), s.Padding(0, 14), s.FontSize(fsControl), s.TextColor(cInk), oneLine)
)

func (a *App) openCross() {
	x := a.cross
	x.open.Set(true)
	a.ctx.After(16*time.Millisecond, func() {
		if x.field != nil {
			x.field.Focus()
			x.field.SetTextSelection(0, len([]rune(x.query.Peek())))
		}
	})
}

func (a *App) closeCross() {
	a.cross.open.Set(false)
	a.ctx.After(16*time.Millisecond, func() {
		if a.viewer.Peek() == "" && a.gridEl.Valid() {
			a.gridEl.Focus()
		}
	})
}

// crossLayer はウィンドウ全体に重ねる横断検索の面。閉じても語と結果は残し、次に開いたときに戻す。
func (a *App) crossLayer() {
	x := a.cross
	c := ui.Current()
	bar := c.TitleBar()
	ui.Column().Style(absFill, s.Background(cPaper),
		ui.Animate(&ui.Transition{Animation: springSoft, AfterExits: true, ExitDuration: 120 * time.Millisecond}),
		s.Enter(s.Opacity(0), s.Y(8)), s.Exit(s.Opacity(0))).Children(func() {
		ui.Row().DragWindow().Style(crossBar, s.Dynamic(func() s.Attr { return s.Padding(0, bar.Get().Right+8, 0, 16) })).Children(func() {
			x.field = ui.SearchField(x.query).Placeholder("すべてのライブラリを検索").OnTextKey(func(k ui.TextKey) bool {
				switch {
				case k.Key == ui.KeyEscape:
					a.closeCross()
					return true
				case k.Key == ui.KeyEnter && k.Mods == 0:
					if it := x.sel.Peek(); it != nil {
						a.crossOpen(it, true)
					}
					return true
				case k.Key == ui.KeyDown && len(x.hits.Peek()) > 0 && x.gridEl.Valid():
					x.gridEl.Focus()
					return true
				}
				return false
			})
			x.field.Label("すべてのライブラリを検索")
			x.field.Style(s.Width(480), s.Height(34), s.FontSize(fsBody), s.NoShrink(true))
			a.crossCounts()
			ui.Show(func() bool { return x.phase.Get() == crossSearching }, func() {
				ui.Spinner().Style(s.Width(12), s.Height(12), s.NoShrink(true),
					ui.Animate(&ui.Transition{Animation: fadeQuick}), s.Enter(s.Opacity(0)), s.Exit(s.Opacity(0)))
			})
			ui.Spacer()
			ui.Row().Style(crossClose).Tooltip("閉じる（Esc）").OnClick(a.closeCross).Children(func() { ui.Text("閉じる") })
		})
		ui.Box().Style(s.Grow(1), s.MinHeight(0)).Children(a.crossBody)
		a.crossStatus()
	})

	var cancel func()
	ui.Watch(x.query.Get, func(q, _ string) {
		if cancel != nil {
			cancel()
			cancel = nil
		}
		if q == x.searched {
			return
		}
		cancel = c.After(250*time.Millisecond, func() {
			cancel = nil
			a.crossSearch(x.query.Peek())
		})
	})
}

func (a *App) crossSearch(q string) {
	x := a.cross
	x.seq++
	seq := x.seq
	x.searched = q
	if strings.TrimSpace(q) == "" {
		a.setCrossHits(nil)
		x.phase.Set(crossIdle)
		return
	}
	if !a.methods[crossMethod] {
		a.setCrossHits(nil)
		x.phase.Set(crossUnsupported)
		return
	}
	x.phase.Set(crossSearching)
	go func() {
		var hits []core.CrossHit
		err := a.call(crossMethod, a.withToday(map[string]any{"query": q}), &hits)
		a.post(func() {
			if seq != x.seq {
				return
			}
			if err != nil {
				if errors.Is(err, core.ErrLost) {
					return
				}
				x.problem = err.Error()
				a.setCrossHits(nil)
				x.phase.Set(crossFailed)
				return
			}
			out := make([]*Item, 0, len(hits))
			for _, h := range hits {
				if a.lib(h.Library) != nil {
					out = append(out, newItem(h.Library, h.Item))
				}
			}
			a.setCrossHits(out)
			x.phase.Set(crossDone)
		})
	}()
}

func (a *App) setCrossHits(items []*Item) {
	x := a.cross
	x.gen++
	x.hits.Set(items)
	if len(items) > 0 {
		x.sel.Set(items[0])
		x.scrollTo(items[0])
	} else {
		x.sel.Set(nil)
	}
}

// crossCounts は当たりの件数をライブラリごとに出す。ロック中のライブラリは除外したことを示す。
func (a *App) crossCounts() {
	x := a.cross
	counts := ui.NewMemoFunc(func() []crossCount {
		if x.phase.Get() == crossIdle || x.phase.Get() == crossUnsupported || x.phase.Get() == crossFailed {
			return nil
		}
		n := map[string]int{}
		for _, it := range x.hits.Get() {
			n[it.Lib]++
		}
		var out []crossCount
		for _, l := range a.libs.Get() {
			info := l.Info.Get()
			if n[l.ID] > 0 || info.Locked {
				out = append(out, crossCount{info: info, n: n[l.ID]})
			}
		}
		return out
	}, slices.Equal)
	ui.Show(func() bool { return counts.Get() != nil }, func() {
		ui.Row().Style(rowC, s.Gap(14), s.Margin(0, 0, 0, 8), s.FontSize(fsMeta), s.TextColor(cInk2), s.MinWidth(0), oneLine).Children(func() {
			ui.Text(func() string { return countText(len(x.hits.Get())) + " 件" }).Style(s.FontWeight(s.Bold), s.TextColor(cInk))
			ui.Dynamic(func() {
				for _, cc := range counts.Get() {
					if cc.info.Locked {
						ui.Row().Style(rowC, s.Gap(5), s.TextColor(cMuted)).Children(func() {
							ui.Icon(icLock).Style(s.FontSize(12))
							ui.Text(cc.info.Name + "（ロック中のため除外）")
						})
						continue
					}
					ui.Row().Style(rowC, s.Gap(6)).Children(func() {
						libMark(cc.info, 8)
						ui.Text(cc.info.Name)
						ui.Text(countText(cc.n)).Style(s.TextColor(cMuted))
					})
				}
			})
		})
	})
}

func (a *App) crossBody() {
	x := a.cross
	scr := ui.NewMemo(func() crossPhase {
		p := x.phase.Get()
		if p == crossSearching && len(x.hits.Get()) > 0 {
			return crossDone
		}
		return p
	})
	ui.DynamicOn(scr.Get, func(p crossPhase) {
		switch p {
		case crossIdle:
			a.crossIntro()
		case crossSearching:
			ui.Column().Style(absFill, center).Children(func() { ui.Spinner().Style(s.Width(24), s.Height(24)) })
		case crossUnsupported:
			a.message(icPlug, "横断検索を利用できません", "接続しているコアは、ライブラリをまたぐ検索に対応していません。", "", nil)
		case crossFailed:
			a.message(icAlert, "検索に失敗しました", x.problem, "", nil)
		case crossDone:
			ui.DynamicOn(func() bool { return len(x.hits.Get()) == 0 }, func(empty bool) {
				if empty {
					a.message(icSearch, "一致する項目がありません", "「"+x.searched+"」に一致する項目はどのライブラリにもありません。", "", nil)
					return
				}
				a.crossGrid()
			})
		}
	})
}

func (a *App) crossIntro() {
	ui.Column().Style(absFill, center).Children(func() {
		ui.Column().Style(stateCard, s.Width(440)).Children(func() {
			ui.Box().Style(stateIcon).Children(func() { ui.Icon(icSearch) })
			ui.Text("すべてのライブラリを検索します").Style(stateHead)
			ui.Text("名前・タグ・メモ・フォルダ名などで検索し、一致の強い順に 1 つの一覧に表示します。").Style(stateBody)
			ui.Column().Style(crossLibs).Children(func() {
				ui.Text("検索するライブラリ").Style(s.FontSize(fsTiny), s.TextColor(cMuted), s.Padding(4, 14, 6))
				ui.For(a.libs, func(l *Lib) string { return l.ID }, func(l *Lib) {
					ui.DynamicOn(l.Info.Get, func(info core.Library) {
						ui.Row().Style(crossLib, s.When(func() bool { return info.Locked }, s.TextColor(cMuted))).Children(func() {
							if info.Locked {
								ui.Icon(icLock).Style(s.FontSize(13), s.NoShrink(true))
							} else {
								libMark(info, 8)
							}
							ui.Text(info.Name).Style(s.Grow(1), oneLine)
							if info.Locked {
								ui.Text("ロック中のため除外").Style(s.FontSize(fsTiny), s.TextColor(cMuted), s.NoShrink(true))
							}
						})
					})
				})
			})
		})
	})
}

func (a *App) crossGrid() {
	x := a.cross
	wrap := ui.Column().Style(absFill)
	size := wrap.Size()
	type crossLayout struct {
		layout
		row map[*Item]int
	}
	lay := ui.NewMemoFunc(func() crossLayout {
		l := justify(x.hits.Get(), size.Get().Width-2*padGrid-6, float32(a.rowHeight.Get()))
		out := crossLayout{layout: l, row: map[*Item]int{}}
		for i := range l.rows {
			l.rows[i].key = fmt.Sprintf("%d:%s", x.gen, l.rows[i].key)
			for _, p := range l.rows[i].cells {
				out.row[p.it] = i
			}
		}
		return out
	}, nil)
	wrap.Focusable().FocusRing(false).OnKey(func(ev ui.KeyEvent) bool {
		l := lay.Peek()
		return a.crossKey(ev, l.layout, l.row)
	}).Children(func() {
		list := ui.List(func() []jrow { return lay.Get().rows }, func(r jrow) string { return r.key }, func(r jrow, _ ui.ListRow) {
			if r.pad > 0 {
				ui.Box().Style(s.Height(r.pad))
				return
			}
			ui.Box().Style(s.Height(r.h), s.Width(s.Fill)).Children(func() {
				for _, p := range r.cells {
					a.crossCell(p, r.h)
				}
			})
		}).Style(s.Grow(1), s.Gap(gapGrid)).RowStyle(s.Padding(0, padGrid)).EstimatedRowHeight(rowTarget)
		x.scrollTo = func(it *Item) {
			if i, ok := lay.Peek().row[it]; ok {
				list.ScrollTo(i, 0, springGlide)
			}
		}
	})
	x.gridEl = wrap
	ui.OnCleanup(func() { x.scrollTo = func(*Item) {} })
}

func (a *App) crossCell(p placed, h float32) {
	x := a.cross
	it := p.it
	on := func() bool { return x.sel.Get() == it }
	libName := ""
	if l := a.lib(it.Lib); l != nil {
		libName = l.Info.Peek().Name
	}
	ui.Box().Group().Style(cellBox, s.Position(s.Absolute), s.Left(p.x), s.Top(0), s.Width(p.w), s.Height(h)).
		Label(func() string { return titleOf(it.Data.Get()) + "（" + libName + "）" }).
		OnPointer(func(ev ui.PointerEvent) {
			if ev.Kind != ui.PointerPress || ev.Button != 0 {
				return
			}
			x.sel.Set(it)
			if x.gridEl.Valid() {
				x.gridEl.Focus()
			}
			if ev.Clicks >= 2 {
				a.crossOpen(it, true)
			}
		}).
		ContextMenu(func(m *ui.Menu) {
			x.sel.Set(it)
			a.crossMenu(m, it)
		}).
		Children(func() {
			ui.Box().Style(mediaClip).Children(func() {
				a.thumbView(it, h, func(*Item) {})
				a.cellBadge(it)
				ui.Column().Style(caption, s.When(on, s.Opacity(1))).Children(func() {
					ui.Text(func() string { return titleOf(it.Data.Get()) }).Style(captionText)
				})
				if l := a.lib(it.Lib); l != nil {
					ui.Row().Style(crossPill, s.MaxWidth(max(p.w-12, 24))).Children(func() {
						libMark(l.Info.Peek(), 7)
						ui.Text(libName).Style(oneLine)
					})
				}
			})
			ui.Box().Style(ring, s.When(on, ringOn))
		})
}

func (a *App) crossMenu(m *ui.Menu, it *Item) {
	path := it.Data.Peek().FilePath
	m.Item("開く").Shortcut(0, ui.KeyEnter).OnClick(func() { a.crossOpen(it, true) })
	m.Item("ライブラリで表示").OnClick(func() { a.crossOpen(it, false) })
	m.Separator()
	m.Item("ファイルの場所を開く").Disabled(path == "").OnClick(func() { mygo.Shell.ShowItemInFolder(path) })
	m.Item("ファイルのパスをコピー").Disabled(path == "").OnClick(func() { mygo.Clipboard.WriteText(path) })
}

// crossKey は矢印で選択を動かし、Enter で開く。Esc で閉じる。
func (a *App) crossKey(ev ui.KeyEvent, lay layout, rowOf map[*Item]int) bool {
	x := a.cross
	shown := x.hits.Peek()
	cur := x.sel.Peek()
	idx := slices.Index(shown, cur)
	move := func(i int) {
		if len(shown) == 0 {
			return
		}
		it := shown[max(0, min(i, len(shown)-1))]
		x.sel.Set(it)
		x.scrollTo(it)
	}
	switch ev.Key {
	case ui.KeyEscape:
		a.closeCross()
		return true
	case ui.KeyEnter, ui.KeySpace:
		if cur != nil {
			a.crossOpen(cur, true)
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
		r, ok := rowOf[cur]
		if !ok {
			move(0)
			return true
		}
		var cx float32
		for _, p := range lay.rows[r].cells {
			if p.it == cur {
				cx = p.x + p.w/2
			}
		}
		next := r + 1
		if ev.Key == ui.KeyUp {
			next = r - 1
		}
		if next < 0 || next >= len(lay.rows) || lay.rows[next].pad > 0 {
			if ev.Key == ui.KeyUp && x.field != nil {
				x.field.Focus()
			}
			return true
		}
		var best *Item
		dist := float32(math.MaxFloat32)
		for _, p := range lay.rows[next].cells {
			if d := float32(math.Abs(float64(p.x + p.w/2 - cx))); d < dist {
				best, dist = p.it, d
			}
		}
		x.sel.Set(best)
		x.scrollTo(best)
		return true
	}
	return false
}

// crossOpen は項目のライブラリに切り替える。view ならすべての項目を見てビューアで開き、そうでなければ項目のあるフォルダを見て選ぶ。
func (a *App) crossOpen(it *Item, view bool) {
	l := a.lib(it.Lib)
	if l == nil {
		return
	}
	w := Where{Lib: it.Lib, Kind: PlaceAll}
	if f := it.Data.Peek().Folder; !view && f != "" {
		w = Where{Lib: it.Lib, Kind: PlaceFolder, ID: f}
	}
	a.cross.open.Set(false)
	a.viewer.Set("")
	a.reveal = &revealReq{lib: it.Lib, id: it.ID, view: view}
	switch {
	case a.where.Peek() != w:
		a.choose(w)
	case a.query.Peek() != "":
		a.query.Set("")
	default:
		a.revealPending(w.Lib, a.order.Peek())
	}
}

// revealPending は relist で一覧が届いたときに呼ぶ。待っている項目があれば選び、頼まれていればビューアで開く。
func (a *App) revealPending(lib string, shown []*Item) {
	r := a.reveal
	l := a.lib(lib)
	if r == nil || r.lib != lib || l == nil || !l.Loaded.Peek() {
		return
	}
	a.reveal = nil
	if !slices.ContainsFunc(shown, func(it *Item) bool { return it.ID == r.id }) {
		a.ctx.Toast("項目が見つかりません")
		return
	}
	a.pickOne(r.id)
	a.ctx.After(16*time.Millisecond, func() {
		a.scrollTo(r.id)
		if r.view {
			a.openViewer(r.id)
		} else if a.gridEl.Valid() {
			a.gridEl.Focus()
		}
	})
}

// crossStatus は選んだ項目の名前・形式・ライブラリとフォルダを出す。
func (a *App) crossStatus() {
	x := a.cross
	ui.Row().Style(statusBox).Children(func() {
		ui.DynamicOn(x.sel.Get, func(it *Item) {
			if it != nil {
				d := it.Data.Peek()
				ui.Icon(kindIcon(kindOf(d))).Style(s.FontSize(14), s.NoShrink(true))
				ui.Text(d.Name).Style(s.FontWeight(s.Medium), s.TextColor(cInk), s.MinWidth(0), s.Shrink(1), oneLine)
				if m := metaText(d); m != "" {
					ui.Text(m).Style(s.NoShrink(true))
				}
				if l := a.lib(it.Lib); l != nil {
					where := l.Info.Peek().Name
					if p := a.folderPath(it.Lib, d.Folder); p != "" {
						where += " › " + p
					}
					ui.Row().Style(rowC, s.Gap(5), s.MinWidth(0), s.Shrink(1)).Children(func() {
						libMark(l.Info.Peek(), 7)
						ui.Text(where).Style(oneLine)
					})
				}
			}
			ui.Spacer()
			ui.Row().Style(rowC, s.Gap(6), s.NoShrink(true)).Children(func() {
				if it != nil {
					ui.Text("Enter").Style(kbd)
					ui.Text("で開く ・")
				}
				ui.Text("Esc").Style(kbd)
				ui.Text("で閉じる")
			})
		})
	})
}
