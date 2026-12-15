package main

import (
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
	statusBox   = s.Of(rowC, s.Height(hStatus), s.NoShrink(true), s.Gap(8), s.Padding(0, 12, 0, 16),
		s.BorderWidth(1, 0, 0, 0), s.BorderColor(cLine), s.FontSize(fsMeta), s.TextColor(cMuted), oneLine)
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
	case PlaceTrash:
		return "削除済み", lib
	case PlaceFolders:
		return "すべてのフォルダ", lib
	case PlaceTags:
		return "すべてのタグ", lib
	case PlaceTag:
		return w.ID, lib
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
		a.sortButton()
		a.filterButton()
		a.detailButton()
	})
	ui.Watch(a.sort.Get, func(v, prev string) {
		if prev != "" && v != prev {
			a.persist()
		}
	})
}

// headRow は帯の名前と、その後ろに続くもの。of が変わったらまとめて入れ替え、後ろの文字が長さの違う名前の上を滑らないようにする。
func headRow[K comparable](of func() K, view func(K)) {
	ui.DynamicOn(of, func(k K) {
		ui.Row().Style(rowC, s.Gap(4), s.Grow(1), s.Basis(0), s.MinWidth(0), pageSwap).Children(func() { view(k) })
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
		if a.canFilter() && a.filter.Get() != nil {
			return n + " / " + numberText(a.total.Get()) + " 件"
		}
		return n + " 件"
	}).Style(crumbText, slide, s.Padding(0, 0, 0, 6), s.NoShrink(true)).ContentTransition(rollText)
	ui.Show(a.listing, func() {
		ui.Spinner().Style(s.Width(12), s.Height(12), s.Margin(0, 0, 0, 6), fadeSwap)
	})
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

// shownCount は帯の件数。フォルダのページではフォルダの数、タグのページでは上位のタグの数。
func (a *App) shownCount() int {
	if a.indexShown() {
		l := a.lib(a.where.Get().Lib)
		if l == nil {
			return 0
		}
		if a.where.Get().Kind == PlaceFolders {
			return len(l.Folders.Get())
		}
		return topTagCount(l.Tags.Get())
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

type statusKey struct {
	id    string
	many  bool
	trash bool
}

var statusButton = s.Of(rowC, s.Height(24), s.Gap(5), s.Padding(0, 8), s.Radius(rSm), s.NoShrink(true), s.FontWeight(s.Medium),
	s.TextColor(cInk2), pressFace)

// statusbar は選んでいる項目の名前・形式・大きさ・タグ・フォルダを出す。何も選んでいなければ裏の処理の進み具合を出す。削除済みでは元の場所と、元に戻す・完全に削除のボタンを出す。
func (a *App) statusbar() {
	ui.Row().Style(statusBox, a.paneRow()).Children(func() {
		ui.Show(func() bool { return a.busy.Get() != "" }, func() {
			ui.Row().Style(rowC, s.Gap(8), s.NoShrink(true), fadeSwap).Children(func() {
				ui.Spinner().Style(s.Width(12), s.Height(12), s.NoShrink(true))
				ui.Text(a.busy.Get).Style(s.TextColor(cInk2), s.Padding(0, 8, 0, 0), s.NoShrink(true))
			})
		})
		ui.DynamicOn(func() statusKey {
			return statusKey{id: a.selected.Get(), many: a.pickCount() > 1, trash: a.where.Get().Kind == PlaceTrash}
		}, func(k statusKey) {
			ui.Row().Style(rowC, s.Gap(8), s.Grow(1), s.MinWidth(0), fadeSwap).Children(func() { a.statusText(k) })
		})
	})
}

func (a *App) statusText(k statusKey) {
	if k.many {
		ui.Text(func() string { return fmt.Sprintf("%s 件を選択", countText(a.pickCount())) }).
			Style(s.FontWeight(s.Medium), s.TextColor(cInk)).ContentTransition(rollText)
		ui.Spacer()
		ui.Row().Style(rowC, s.Gap(6), s.NoShrink(true)).Children(func() {
			ui.Text("Esc").Style(kbd)
			ui.Text("で選択を解除")
		})
		return
	}
	it := a.item(k.id)
	if k.trash {
		a.trashStatus(it)
		return
	}
	if it == nil {
		ui.Text(func() string {
			l := a.lib(a.where.Get().Lib)
			if l == nil {
				return ""
			}
			if n := l.Pending.Get(); n > 0 {
				return fmt.Sprintf("サムネイルを生成しています（%s 件）", countText(n))
			}
			return ""
		}).Style(s.Grow(1)).ContentTransition(rollText)
		return
	}
	ui.Dynamic(func() {
		d := it.Data.Get()
		ui.Icon(kindIcon(kindOf(d))).Style(s.FontSize(14), s.NoShrink(true))
		ui.Text(d.Name).Style(s.FontWeight(s.Medium), s.TextColor(cInk), s.MinWidth(0), s.Shrink(1), oneLine)
		var meta []string
		if !d.Note && d.Ext != "" {
			meta = append(meta, strings.ToLower(d.Ext))
		}
		if dm := dimsText(d); dm != "" {
			meta = append(meta, dm)
		}
		if len(meta) > 0 {
			ui.Text(strings.Join(meta, " ・ ")).Style(s.NoShrink(true))
		}
		for _, t := range d.Tags[:min(len(d.Tags), 3)] {
			ui.Row().Style(tagChip, s.Height(20)).Children(func() { ui.Text(t) })
		}
		if len(d.Tags) > 3 {
			ui.Text(fmt.Sprintf("ほか %d 件", len(d.Tags)-3)).Style(s.NoShrink(true))
		}
		if f := a.folderName(it.Lib, d.Folder); f != "" {
			ui.Row().Style(folderChip, s.Height(20)).Children(func() {
				ui.Icon(icFolder).Style(s.FontSize(12))
				ui.Text(f)
			})
		}
		ui.Spacer()
		ui.Row().Style(rowC, s.Gap(6), s.NoShrink(true)).Children(func() {
			ui.Text("Space").Style(kbd)
			ui.Text("で詳しく表示")
		})
	})
}

func (a *App) trashStatus(it *Item) {
	lib := a.where.Peek().Lib
	if it == nil {
		ui.Spacer()
		ui.Row().Style(statusButton, s.TextColor(cDanger)).OnClick(func() { a.askPurge(lib, nil) }).
			Disabled(func() bool { return len(a.order.Get()) == 0 }).Children(func() { ui.Text("すべて完全に削除…") })
		return
	}
	d := it.Data.Peek()
	ui.Icon(kindIcon(kindOf(d))).Style(s.FontSize(14), s.NoShrink(true))
	ui.Text(titleOf(d)).Style(s.FontWeight(s.Medium), s.TextColor(cInk), s.MinWidth(0), s.Shrink(1), oneLine)
	ui.Text(a.trashLine(it)).Style(s.MinWidth(0), s.Shrink(1), oneLine)
	ui.Spacer()
	ui.Row().Style(statusButton).OnClick(func() { a.restoreItems([]*Item{it}) }).Children(func() {
		ui.Icon(icUndo).Style(s.FontSize(13))
		ui.Text("元に戻す")
	})
	ui.Row().Style(statusButton, s.TextColor(cDanger)).OnClick(func() { a.askPurge(lib, []*Item{it}) }).Children(func() { ui.Text("完全に削除…") })
	ui.Row().Style(statusButton).OnClick(func() { a.askPurge(lib, nil) }).Children(func() { ui.Text("すべて完全に削除…") })
}
