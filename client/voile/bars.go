package main

import (
	"cmp"
	"fmt"
	"math"
	"slices"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/4OF-fof/patchouli/sdk/go/core"
)

var (
	toolbarBox = s.Of(rowC, s.Height(hToolbar), s.NoShrink(true), s.Gap(4), s.BorderWidth(0, 0, 1, 0), s.BorderColor(cLine))
	titleText  = s.Of(s.FontSize(fsTitle), s.FontWeight(s.Bold), s.TextColor(cInk), oneLine)
	crumbText  = s.Of(s.FontSize(fsControl), s.TextColor(cMuted), oneLine)
	// crumbBox はパンくずの 1 段。ドロップ先の線を出しても動かないよう、線の幅をいつも取る。縮めても「…」が入る幅は残す
	crumbBox = s.Of(rowC, s.Height(24), s.Padding(0, 5), s.BorderWidth(1), s.BorderColor(s.Transparent), s.Radius(rSm), s.MinWidth(26), s.Shrink(1),
		s.FontSize(fsControl), s.TextColor(cMuted), oneLine)
	crumbOver = s.Of(chosenFace, s.TextColor(cAccentInk), s.BorderColor(cAccent))
	// shrinkFirst は足りない幅をすべて引き受ける。隣の名前がわずかでも縮むと省略されるので、比べものにならない大きさにしてある
	shrinkFirst = s.Of(s.MinWidth(0), s.Shrink(1e9))
)

var sortNames = map[string]string{"moved": "更新順", "name": "名前順", "kind": "種類順"}

var placeNames = map[PlaceKind]string{
	PlaceAll:      "すべて",
	PlaceUnsorted: "未整理",
	PlaceRecent:   "最近",
	PlaceTrash:    "削除済み",
	PlaceFolders:  "すべてのフォルダ",
	PlaceTags:     "すべてのタグ",
	PlaceOrphans:  "ファイルのない情報",
}

// crumb はパンくずの 1 段。
type crumb struct {
	where Where
	name  string
}

// outerCrumb は見ている場所より外側の段。up は見ている場所から数えた段の数。
type outerCrumb struct {
	crumb
	up int
}

// room は幅が足りないときの縮め方。外側の段から順に縮めて消し、見ている場所のすぐ外側の 2 段は「…」と区切りの印の幅を残す。
// 隣の名前がわずかでも縮むと省略されるので、縮む割合は 1 段ごとに比べものにならない大きさにする。
func (c outerCrumb) room() s.Attr {
	least := float32(0)
	if c.up <= 2 {
		least = 40
	}
	return s.Of(s.Shrink(math.Pow(1e6, float64(min(c.up, 5)))), s.MinWidth(least), s.Overflow(s.Clip))
}

// crumbs は外側から w まで並べたパンくず。top はフォルダのいちばん外側の段に置く場所。
func (a *App) crumbs(w Where, top PlaceKind) []crumb {
	l := a.lib(w.Lib)
	if l == nil {
		return []crumb{{w, "Voile"}}
	}
	page := func(k PlaceKind) crumb { return crumb{Where{Lib: w.Lib, Kind: k}, placeNames[k]} }
	switch w.Kind {
	case PlaceFolder:
		folders := byFolderID(l.Folders.Get())
		var out []crumb
		for f, ok := folders[w.ID]; ok; f, ok = folders[f.Parent] {
			out = append(out, crumb{Where{Lib: w.Lib, Kind: PlaceFolder, ID: f.ID}, f.Name})
		}
		if len(out) == 0 {
			return []crumb{{where: w}}
		}
		out = append(out, page(top))
		slices.Reverse(out)
		return out
	case PlaceClassify:
		return append(a.crumbs(Where{Lib: w.Lib, Kind: PlaceFolder, ID: w.ID}, top), crumb{w, "分類"})
	case PlaceTag:
		return []crumb{page(PlaceTags), {w, w.ID}}
	case PlaceSmart:
		if sm := l.smart(w.ID); sm != nil {
			return []crumb{{w, sm.Name}}
		}
		return []crumb{{where: w}}
	}
	return []crumb{page(w.Kind)}
}

// crumbButton はパンくずの、押すとその段へ移る名前。
func crumbButton(name string, open func()) ui.Element {
	return ui.Box().Style(crumbBox, pressFace).Label(name).TooltipTruncated().OnClick(open).Children(func() { ui.Text(name).Style(oneLine) })
}

func crumbMark() {
	ui.Icon(icChevR).Style(s.FontSize(12), s.TextColor(cFaint), s.NoShrink(true))
}

// crumbDrop は w がフォルダかライブラリの直下なら、ドロップしたものをそこへ移す。
func (a *App) crumbDrop(el ui.Element, w Where) {
	switch w.Kind {
	case PlaceAll, PlaceFolders, PlaceFolder:
		over := ui.NewSignal(false)
		el.Style(s.When(over, crumbOver))
		a.folderDrop(el, w.Lib, w.ID, over)
	}
}

// openCrumb は w へ移る。検索しているあいだに見ている場所を押したら、検索だけをやめる。
func (a *App) openCrumb(w Where) {
	if a.where.Peek() == w {
		a.query.Set("")
		return
	}
	a.choose(w)
}

// indexShown はフォルダやタグを並べるページを出しているか。検索中はライブラリ全体の検索結果を出す。
func (a *App) indexShown() bool {
	return a.where.Get().Kind.isIndex() && a.query.Get() == ""
}

// overBar は上の帯の高さの中央に view を重ねて置く。列の開閉で下の帯が入れ替わっても、ボタンは消えずに同じ位置に残る
func overBar(at func(ui.TitleBar) s.Attr, view func()) {
	bar := ui.Current().TitleBar()
	ui.Box().Style(s.Position(s.Absolute), s.Top((hToolbar-hControl)/2), s.Dynamic(func() s.Attr { return at(bar.Get()) })).Children(view)
}

func (a *App) toolbar() {
	c := ui.Current()
	bar := c.TitleBar()
	row := ui.Row().DragWindow().Style(toolbarBox, s.Dynamic(func() s.Attr { return s.Padding(0, bar.Get().Right+8, 0, 0) }))
	a.dragScroller(row, -1)
	row.Children(func() {
		ui.Row().Style(rowC, s.Gap(4), s.Grow(1), s.Basis(0), s.MinWidth(0), ui.Animate(&paneGlide), s.Dynamic(func() s.Attr {
			left := sidebarButtonLeft(bar.Get()) + 3*(hControl+4)
			if a.sidebarOpen.Get() {
				left = wSidebar + 16
			}
			return s.Margin(0, 0, 0, left)
		})).Children(a.placeHead)
		a.rowSlider()
		ui.Row().Style(rowC, s.Gap(4), s.Grow(1), s.Basis(0), s.Justify(s.End)).Children(func() {
			ui.Show(func() bool { return a.where.Get().Kind == PlaceClassify }, a.classifyActions, func() {
				ui.Row().Style(rowC, s.Gap(4)).Children(func() {
					a.searchEl = ui.SearchField(a.query).Placeholder("名前・タグ・メモで検索")
					a.searchEl.Label("検索")
					a.searchEl.Style(s.Width(240), s.Height(hControl), s.Margin(0, 4, 0, 4), s.FontSize(fsControl), s.NoShrink(true))
					a.newSuggest().attach(a.searchEl)
					a.sortButton()
					a.filterButton()
					a.nestButton()
					a.detailButton()
				})
			})
		})
	})
	ui.Watch(a.sort.Get, func(v, prev string) {
		if prev != "" && v != prev {
			a.persist()
		}
	})
	ui.Watch(a.rowHeight.Get, func(v, prev float64) {
		if prev != 0 && v != prev {
			a.persist()
		}
	})
}

// rowSlider は帯の中央に置く、一覧の行の高さを段ごとに変えるスライダー。両端の − と ＋ は 1 段ずつ変える。カードを並べないページでは薄くする。
func (a *App) rowSlider() {
	const knob, track float32 = 12, 3
	// span はつまみの中心が動く幅。両端にはつまみの半分の余白を取り、つまみを線の端からはみ出させない
	const span = wRowSlider - knob
	at := func() float32 { return span * float32((a.rowHeight.Get()-rowLeast)/(rowMost-rowLeast)) }
	ui.Row().Style(rowC, s.Gap(2), s.NoShrink(true), s.Margin(0, 12)).Disabled(a.indexShown).Children(func() {
		rowStepButton(icMinus, "カードを縮小", "Ctrl −", func() { a.zoom(-1) })
		ui.SliderBase(a.rowHeight, float64(rowLeast), float64(rowMost), ui.SliderOptions{Step: rowStep}).Label("カードのサイズ").
			Style(s.Width(wRowSlider), s.Height(20), s.Padding(0, knob/2)).Children(func() {
			line := s.Of(s.Position(s.Absolute), s.Left(knob/2), s.Top((20-track)/2), s.Height(track), s.Radius(track/2))
			ui.Box().PassThrough(true).Style(line, s.Width(span), s.Background(cFaint))
			ui.Box().PassThrough(true).Style(line, s.Background(cInk3), s.Dynamic(func() s.Attr { return s.Width(at()) }))
			ui.Box().PassThrough(true).Style(s.Position(s.Absolute), s.Top((20-knob)/2), s.Width(knob), s.Height(knob), s.Radius(knob/2),
				s.Background(cInk), s.Dynamic(func() s.Attr { return s.Left(at()) }))
		})
		rowStepButton(icPlus, "カードを拡大", "Ctrl ＋", func() { a.zoom(1) })
	})
}

func rowStepButton(icon *ui.SVG, label, key string, run func()) {
	ui.Box().Style(s.Width(20), s.Height(20), center, s.TextColor(cMuted), pressPart).Label(label).Tooltip(label + "（" + key + "）").OnClick(run).
		Children(func() { ui.Icon(icon).Style(s.FontSize(12)) })
}

// headRow は帯の名前と、その後ろに続くもの。of が変わったらまとめてすぐ入れ替え、後ろの文字が長さの違う名前の上を滑らないようにする。
func headRow[K comparable](of func() K, view func(K)) {
	ui.DynamicOn(of, func(k K) {
		ui.Row().Style(rowC, s.Gap(4), s.Grow(1), s.Basis(0), s.MinWidth(0)).Children(func() { view(k) })
	})
}

type headKey struct {
	where  Where
	search bool
}

// placeHead は上の帯の左の、見ている場所のパンくず・ピン・件数。
func (a *App) placeHead() {
	headRow(func() headKey { return headKey{a.where.Get(), a.query.Get() != ""} }, a.headText)
}

func (a *App) headText(k headKey) {
	top := trail.top(k.where.Lib)
	steps := ui.NewMemoFunc(func() []crumb { return a.crumbs(k.where, top) }, slices.Equal)
	// 名前の左の余白のぶんだけ戻し、文字を帯の左端にそろえる
	ui.Row().Style(rowC, s.Gap(2), s.MinWidth(0), s.Margin(0, 0, 0, -6)).Children(func() {
		ui.For(func() []outerCrumb {
			list := steps.Get()
			if !k.search {
				list = list[:len(list)-1]
			}
			out := make([]outerCrumb, len(list))
			for i, c := range list {
				out[i] = outerCrumb{c, len(list) - i}
			}
			return out
		}, func(c outerCrumb) outerCrumb { return c }, func(c outerCrumb) {
			ui.Row().Style(rowC, s.Gap(2), c.room()).Children(func() {
				a.crumbDrop(crumbButton(c.name, func() { a.openCrumb(c.where) }), c.where)
				crumbMark()
			})
		})
		here := ui.Box().Style(crumbBox, slide)
		if !k.search {
			a.crumbDrop(here, k.where)
		}
		here.Children(func() {
			ui.Text(func() string {
				if k.search {
					return "「" + a.query.Get() + "」の検索結果"
				}
				c := steps.Get()
				return c[len(c)-1].name
			}).Style(titleText).ContentTransition(swapText)
		})
	})
	if !k.search && (k.where.Kind == PlaceFolder || k.where.Kind == PlaceTag) {
		a.pinButton(Pin{Kind: k.where.Kind, ID: k.where.ID})
		a.placeButton(k.where)
	}
	if !k.search && k.where.Kind == PlaceSmart {
		a.placeButton(k.where)
	}
	if !k.search && k.where.Kind == PlaceTrash {
		a.purgeButton(k.where.Lib)
	}
	ui.Text(func() string {
		if a.phase.Get() != PhaseReady || k.where.Lib == "" {
			return ""
		}
		n := numberText(a.shownCount())
		if k.where.Kind != PlaceSmart && a.canFilter() && a.filter.Get() != nil && a.nearNow() == nil {
			return n + " / " + numberText(a.total.Get()) + " 件"
		}
		return n + " 件"
	}).Style(crumbText, slide, s.Padding(0, 0, 0, 6), s.NoShrink(true)).ContentTransition(rollText)
	ui.Show(func() bool { return a.listing.Get() || a.busy.Get() != "" }, func() {
		ui.Row().Style(rowC, s.Gap(6), s.Margin(0, 0, 0, 6), s.NoShrink(true), fadeSwap).Children(func() {
			ui.Spinner().Style(s.Width(12), s.Height(12), s.NoShrink(true))
			ui.Show(func() bool { return a.busy.Get() != "" }, func() {
				// 消えていくあいだは最後の文字のまま出す
				text := a.busy.Peek()
				ui.Text(func() string {
					text = cmp.Or(a.busy.Get(), text)
					return text
				}).Style(crumbText)
			})
		})
	})
}

// placeButton は見ているフォルダ・タグ・スマートフォルダのメニューのボタン。
func (a *App) placeButton(w Where) {
	label := "フォルダの操作"
	switch w.Kind {
	case PlaceTag:
		label = "タグの操作"
	case PlaceSmart:
		label = "スマートフォルダの操作"
	}
	btn := ui.Box().Style(pinBox).Label(label).Tooltip(label)
	open := dropMenu(btn, ui.SideBottom, s.Start, a.placeMenu(w))
	btn.Style(s.When(open.Get, iconButtonOn)).Children(func() { ui.Icon(icMore).Style(s.FontSize(14)) })
}

// purgeButton は削除済みの項目をすべて完全に削除するボタン。
func (a *App) purgeButton(lib string) {
	label := "すべて完全に削除…"
	ui.Box().Style(pinBox, s.TextColor(cDanger), s.Hover(s.TextColor(cDanger))).Label(label).Tooltip(label).
		Disabled(func() bool { l := a.lib(lib); return l == nil || l.Trash.Get() == 0 }).
		OnClick(func() { a.askPurge(lib, nil) }).
		Children(func() { ui.Icon(icTrash).Style(s.FontSize(14)) })
}

// canSort は並び順を選べる場所か。検索の結果は当たりの強い順、削除済みは削除した順に並ぶ。
func (a *App) canSort() bool { return a.canFilter() && a.query.Get() == "" }

func (a *App) sortMenu(m *ui.Menu) {
	for _, v := range []string{"moved", "name", "kind"} {
		m.Item(sortNames[v]).Radio(a.sort.Peek() == v).OnClick(func() { a.sort.Set(v) })
	}
}

func (a *App) sortButton() {
	btn := ui.Box().Style(iconButton).Label("並び順").Tooltip(func() string { return "並び順：" + sortNames[a.sort.Get()] }).
		Disabled(func() bool { return !a.canSort() })
	open := dropMenu(btn, ui.SideBottom, s.End, a.sortMenu)
	btn.Style(s.When(open.Get, iconButtonOn)).Children(func() { ui.Icon(icSort).Style(s.FontSize(16)) })
}

// canNest はフォルダを展開・格納できる場所か。検索とフィルタの結果は、いつも中のフォルダの項目も含めて並べる。
func (a *App) canNest() bool {
	if a.query.Get() != "" || !a.ready() {
		return false
	}
	switch a.where.Get().Kind {
	case PlaceFolders:
		return true
	case PlaceAll, PlaceFolder:
		return a.filter.Get() == nil
	}
	return false
}

// nested は見ている場所でフォルダを格納して並べるか。
func (a *App) nested() bool { return a.canNest() && !a.flat.Get() }

// nestButton はフォルダの展開と格納の切り替え。アイコンは今の状態、ツールチップは押したときにすることを出す。
func (a *App) nestButton() {
	label := func() string {
		if a.flat.Get() {
			return "フォルダを格納"
		}
		return "フォルダを展開"
	}
	ui.Box().Style(iconButton).Label(label).Tooltip(label).
		Disabled(func() bool { return !a.canNest() }).
		OnClick(func() {
			a.flat.Set(!a.flat.Peek())
			a.persist()
		}).
		Children(func() {
			ui.Icon(func() *ui.SVG {
				if a.flat.Get() {
					return icOpenDir
				}
				return icFolder
			}).Style(s.FontSize(16)).ContentTransition(swapText)
		})
}

// detailButton は右の列の切り替え。一覧の帯とビューアーの同じ位置に置き、列の開閉のあいだも出したままにする
func (a *App) detailButton() {
	index := func() bool { return a.indexShown() && a.viewer.Get() == "" }
	ui.Box().Style(iconButton, s.When(func() bool { return a.detail.Get() && !index() }, iconButtonOn)).
		Disabled(index).
		Tooltip(func() string {
			if a.detail.Get() {
				return "詳細パネルを隠す（I）"
			}
			return "詳細パネルを表示（I）"
		}).
		OnClick(a.toggleDetail).
		Children(func() { ui.Icon(icInfo).Style(s.FontSize(16)) })
}

func (a *App) toggleDetail() {
	a.detail.Set(!a.detail.Peek())
	a.persist()
}

// shownCount は帯の件数。フォルダのページではフォルダの数、タグのページでは上位のタグの数。フォルダを格納していても、中の分を含む。
func (a *App) shownCount() int {
	if a.indexShown() {
		l := a.lib(a.where.Get().Lib)
		if l == nil {
			return 0
		}
		switch a.where.Get().Kind {
		case PlaceFolders:
			return len(l.Folders.Get())
		case PlaceOrphans:
			return len(l.Orphans.Get())
		}
		return topTagCount(l.Tags.Get())
	}
	if a.orderOf.Get().nest {
		return a.total.Get()
	}
	return len(a.order.Get())
}

// dimsText は画像と動画の解像度。ほかの種類の Width と Height はサムネイルの大きさなので出さない。
func dimsText(d core.Item) string {
	if k := kindOf(d); (k == KindImage || k == KindVideo) && d.Width > 0 && d.Height > 0 {
		return fmt.Sprintf("%d × %d", d.Width, d.Height)
	}
	return ""
}

func (a *App) folderName(lib, id string) string {
	if id == "" {
		return ""
	}
	if l := a.lib(lib); l != nil {
		for _, f := range l.Folders.Peek() {
			if f.ID == id {
				return f.Name
			}
		}
	}
	return ""
}
