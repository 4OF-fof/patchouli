package main

import (
	"cmp"
	"fmt"
	"strings"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/4OF-fof/patchouli/sdk/go/core"
)

var (
	toolbarBox = s.Of(rowC, s.Height(hToolbar), s.NoShrink(true), s.Gap(4), s.BorderWidth(0, 0, 1, 0), s.BorderColor(cLine))
	titleText  = s.Of(s.FontSize(fsTitle), s.FontWeight(s.Bold), s.TextColor(cInk), oneLine)
	crumbText  = s.Of(s.FontSize(fsControl), s.TextColor(cMuted), oneLine)
	// shrinkFirst は足りない幅をすべて引き受ける。隣の名前がわずかでも縮むと省略されるので、比べものにならない大きさにしてある
	shrinkFirst = s.Of(s.MinWidth(0), s.Shrink(1e9))
)

var sortNames = map[string]string{"moved": "更新順", "name": "名前順", "kind": "種類順"}

func (a *App) placeTitle(w Where) (title, crumb string) {
	l := a.lib(w.Lib)
	if l == nil {
		return "Voile", ""
	}
	lib := l.Info.Get().Name
	switch w.Kind {
	case PlaceUnsorted:
		return "未整理", lib
	case PlaceRecent:
		return "最近", lib
	case PlaceTrash:
		return "削除済み", lib
	case PlaceFolders:
		return "すべてのフォルダ", lib
	case PlaceTags:
		return "すべてのタグ", lib
	case PlaceOrphans:
		return "ファイルのない情報", lib
	case PlaceTag:
		return w.ID, lib
	case PlaceSmart:
		if sm := l.smart(w.ID); sm != nil {
			return sm.Name, lib
		}
		return "", lib
	case PlaceFolder:
		for _, f := range l.Folders.Get() {
			if f.ID == w.ID {
				if len(f.Path) > 1 {
					return f.Name, lib + " › " + strings.Join(f.Path[:len(f.Path)-1], " › ")
				}
				return f.Name, lib
			}
		}
		return "", lib
	}
	return lib, ""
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
	ui.Row().DragWindow().Style(toolbarBox, s.Dynamic(func() s.Attr { return s.Padding(0, bar.Get().Right+8, 0, 0) })).Children(func() {
		ui.Row().Style(rowC, s.Gap(4), s.Grow(1), s.Basis(0), s.MinWidth(0), ui.Animate(&paneGlide), s.Dynamic(func() s.Attr {
			left := sidebarButtonLeft(bar.Get()) + 3*(hControl+4)
			if a.sidebarOpen.Get() {
				left = wSidebar + 16
			}
			return s.Margin(0, 0, 0, left)
		})).Children(a.placeHead)
		a.searchEl = ui.SearchField(a.query).Placeholder("名前・タグ・メモで検索")
		a.searchEl.Label("検索")
		a.searchEl.Style(s.Width(240), s.Height(hControl), s.Margin(0, 4, 0, 4), s.FontSize(fsControl), s.NoShrink(true))
		a.newSuggest().attach(a.searchEl)
		a.sortButton()
		a.filterButton()
		a.nestButton()
		a.detailButton()
	})
	ui.Watch(a.sort.Get, func(v, prev string) {
		if prev != "" && v != prev {
			a.persist()
		}
	})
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

// placeHead は上の帯の左の、見ている場所の名前・ピン・道筋・件数。
func (a *App) placeHead() {
	headRow(func() headKey { return headKey{a.where.Get(), a.query.Get() != ""} }, a.headText)
}

func (a *App) headText(k headKey) {
	ui.Text(func() string {
		if k.search {
			return "「" + a.query.Get() + "」の検索結果"
		}
		t, _ := a.placeTitle(k.where)
		return t
	}).Style(titleText, s.MinWidth(0), s.Padding(0, 4, 0, 0)).ContentTransition(swapText)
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
		t, cr := a.placeTitle(k.where)
		if k.search {
			if cr == "" {
				return t
			}
			return cr + " › " + t
		}
		return cr
	}).Style(crumbText, slide, shrinkFirst).ContentTransition(swapText)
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

// nestButton はフォルダの展開と格納の切り替え。アイコンとツールチップは、押したときにすることを出す。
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
					return icFold
				}
				return icUnfold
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
				return "右の列を隠す（I）"
			}
			return "右の列を表示（I）"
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
