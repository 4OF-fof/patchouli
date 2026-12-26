package main

import (
	"slices"
	"strconv"
	"strings"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

var (
	sideBox = s.Of(s.Position(s.Absolute), s.Top(0), s.Bottom(0), s.Left(0), s.Width(wSidebar), s.Background(cSide),
		s.BorderWidth(0, 1, 0, 0), s.BorderColor(cLine),
		ui.Animate(&ui.Transition{Animation: moveSoft, Pose: true}), s.Enter(s.X(-wSidebar)), s.Exit(s.X(-wSidebar)))
	sideRow = s.Of(rowC, s.Height(hSideRow), s.NoShrink(true), s.Gap(8), s.Padding(0, 8), s.Margin(0, 8), s.Radius(rMd),
		s.FontSize(fsControl), s.TextColor(cInk2), pressFace, oneLine, s.Pressed(s.Scale(0.99)))
	sideRowOn = s.Of(chosenFace, s.TextColor(cInk))
	sideIcon  = s.Of(s.FontSize(15), s.TextColor(cMuted), s.NoShrink(true))
	sideCount = s.Of(s.FontSize(fsTiny), s.TextColor(cMuted), s.NoShrink(true))
	sideHead  = s.Of(rowC, s.Height(hSideRow), s.NoShrink(true), s.Gap(4), s.Padding(0, 0, 0, 8), s.Margin(8, 8, 0), s.Radius(rMd),
		s.FontSize(fsTiny), s.FontWeight(s.Bold), s.TextColor(cMuted), s.LetterSpacing(0.4))
	libSwitch  = s.Of(sideRow, s.Height(32), s.Margin(0), s.Grow(1), s.MinWidth(0), s.TextColor(cInk), s.FontWeight(s.Medium))
	headButton = s.Of(s.Width(22), s.Height(22), s.Margin(0, 0, 0, 2), s.Radius(rSm), center, s.NoShrink(true), s.TextColor(cMuted), pressFace)
	twisty     = s.Of(s.Width(12), s.FontSize(12), s.TextColor(cFaint), s.NoShrink(true), center, faceMotion)
	libDot     = s.Of(s.Width(8), s.Height(8), s.Radius(4), s.NoShrink(true))
)

func (a *App) sidebar() {
	ui.Column().Style(sideBox).Children(func() {
		ui.Box().DragWindow().Style(s.Height(hToolbar), s.NoShrink(true))
		ui.ScrollView().Style(s.Grow(1), s.MinHeight(0)).Children(func() {
			ui.Column().Style(s.Padding(0, 0, 16)).Children(func() {
				ui.DynamicOn(a.curLib, a.places)
			})
		})
		ui.Box().Style(s.Height(1), s.Background(cLine), s.NoShrink(true))
		ui.Row().Style(rowC, s.Height(44), s.NoShrink(true), s.Gap(4), s.Padding(0, 8)).Children(func() {
			a.libSwitcher()
			ui.Box().Style(iconButton).Tooltip("設定（Ctrl ,）").OnClick(func() { a.settingsOpen.Set(true) }).
				Children(func() { ui.Icon(icSettings).Style(s.FontSize(16)) })
		})
	})
}

// sidebarButtonLeft は開閉のボタンの左端。窓のボタンが左にある（macOS）ときは、その右に置く
func sidebarButtonLeft(bar ui.TitleBar) float32 { return max(8, bar.Left) }

// leadButtons はサイドバーの開閉と戻る・進むのボタン。ウィンドウの左上に置き、サイドバーの開閉のあいだも出したままにする。
func (a *App) leadButtons() {
	ui.Row().Style(rowC, s.Gap(4)).Children(func() {
		a.sidebarButton()
		a.travelButtons()
	})
}

func (a *App) sidebarButton() {
	ui.Box().Style(iconButton).
		Tooltip(func() string {
			if a.sidebarOpen.Get() {
				return "サイドバーを隠す（Ctrl B）"
			}
			return "サイドバーを表示（Ctrl B）"
		}).
		OnClick(a.toggleSidebar).
		Children(func() { ui.Icon(icSidebar).Style(s.FontSize(16)) })
}

func (a *App) toggleSidebar() {
	a.sidebarOpen.Set(!a.sidebarOpen.Peek())
	a.persist()
}

// curLib は見ているライブラリ。Voile は一度に 1 つのライブラリだけを扱う。
func (a *App) curLib() *Lib {
	a.libs.Get()
	return a.lib(a.where.Get().Lib)
}

// libSwitcher はサイドバーの下端の行。今のライブラリの名前を出し、メニューで切り替える。
func (a *App) libSwitcher() {
	row := ui.Row().Style(libSwitch).Label("ライブラリを切り替え").Tooltip("ライブラリを切り替え")
	open := dropMenu(row, ui.SideTop, s.Start, a.libMenu)
	row.Style(s.When(open.Get, sideRowOn)).Children(func() {
		ui.DynamicOn(a.curLib, func(l *Lib) {
			ui.Row().Style(rowC, s.Gap(8), s.Grow(1), s.MinWidth(0), fadeSwap).Children(func() {
				if l == nil {
					ui.Icon(icFolder).Style(sideIcon)
					ui.Text("ライブラリなし").Style(s.Grow(1), s.TextColor(cMuted), oneLine)
					return
				}
				ui.Show(func() bool { return l.Info.Get().Secret }, func() {
					ui.Icon(icLock).Style(s.FontSize(13), s.TextColor(cMuted), s.NoShrink(true), popIn)
				}, func() {
					ui.Box().Style(libDot, s.Background(libColor(l.ID)), popIn)
				})
				ui.Text(func() string { return l.Info.Get().Name }).Style(s.Grow(1), oneLine).ContentTransition(swapText)
				ui.Show(func() bool { return !l.Loaded.Get() && !l.Info.Get().Locked }, func() {
					ui.Spinner().Style(s.Width(12), s.Height(12), fadeSwap)
				})
			})
		})
		ui.Icon(icChevUD).Style(sideIcon, s.FontSize(13))
	})
}

func (a *App) libMenu(m *ui.Menu) {
	cur := a.where.Peek().Lib
	libs := a.libs.Peek()
	for _, l := range libs {
		info := l.Info.Peek()
		it := m.Item(info.Name).Radio(l.ID == cur).OnClick(func() { a.choose(Where{Lib: l.ID, Kind: PlaceAll}) })
		if info.Locked {
			it.Subtitle("ロック中")
		}
	}
	if len(libs) > 0 {
		m.Separator()
	}
	m.Item("ライブラリを管理").OnClick(func() { a.showCoreWindow("libraries") })
}

// places は見ているライブラリの場所とピン留め。
func (a *App) places(l *Lib) {
	if l == nil {
		return
	}
	ui.Show(func() bool { return l.Loaded.Get() && !l.Info.Get().Locked }, func() {
		ui.Column().Style(fadeSwap).Children(func() {
			a.rootDrop(a.placeRow(l, Where{Lib: l.ID, Kind: PlaceAll}, icGrid, "すべて", l.Count.Get), l)
			a.placeRow(l, Where{Lib: l.ID, Kind: PlaceUnsorted}, icInbox, "未整理", l.Unsorted.Get)
			a.placeRow(l, Where{Lib: l.ID, Kind: PlaceRecent}, icClock, "最近", func() int { return 0 })
			a.placeRow(l, Where{Lib: l.ID, Kind: PlaceTags}, icTag, "すべてのタグ", func() int { return topTagCount(l.Tags.Get()) })
			ui.Show(func() bool { return len(l.Orphans.Get()) > 0 }, func() {
				a.placeRow(l, Where{Lib: l.ID, Kind: PlaceOrphans}, icLost, "ファイルのない情報", func() int { return len(l.Orphans.Get()) }).Style(foldIn)
			})
			ui.Show(func() bool { return l.Trash.Get() > 0 }, func() {
				a.placeRow(l, Where{Lib: l.ID, Kind: PlaceTrash}, icTrash, "削除済み", l.Trash.Get).Style(foldIn)
			})
			a.pinSection(l)
			a.folderSection(l)
			a.smartSection(l)
		})
	})
}

// folderSection はフォルダの木。子のあるフォルダは行の頭の矢印で開閉し、見ているフォルダまでの親は開く。
func (a *App) folderSection(l *Lib) {
	shown := a.fold(sideFold(l.ID, "フォルダ"))
	index := ui.NewMemoFunc(func() folderIndex { return indexFolders(l.Folders.Get()) }, nil)
	here := func(w Where) string {
		if w.Lib == l.ID && w.Kind == PlaceFolder {
			return w.ID
		}
		return ""
	}
	open := a.openRows("side/"+l.ID, slices.Concat(a.state.SideOpen[l.ID], index.Peek().outer(here(a.where.Peek()))))
	open.keep = func(p picks) { a.keepSideOpen(l.ID, index.Peek(), p) }
	ui.Watch(func() string { return here(a.where.Get()) }, func(id, _ string) { open.reveal(index.Peek().outer(id)) })
	ui.Watch(func() Where { return a.where.Get() }, func(w, _ Where) {
		if w.Lib == l.ID && w.Kind == PlaceClassify {
			open.reveal(append(index.Peek().outer(w.ID), w.ID))
		}
	})
	head := a.sectionHead("フォルダ", shown, func() {
		ui.Box().Style(headButton).Label("フォルダを作成").Tooltip("フォルダを作成").OnClick(func() { a.askNewFolder(l.ID, "") }).
			Children(func() { ui.Icon(icPlus).Style(s.FontSize(13)) })
	})
	a.rootDrop(head, l)
	ui.Show(shown, func() {
		ui.Column().Style(foldIn).Children(func() { a.folderRows(l, index, open, "", 0) })
	})
}

// rootDrop は el にドロップしたものを、l の直下（フォルダなし）へ移す。
func (a *App) rootDrop(el ui.Element, l *Lib) {
	over := ui.NewSignal(false)
	el.Style(s.When(over, dropRow))
	a.folderDrop(el, l.ID, "", over)
}

// keepSideOpen は lib のサイドバーで開いているフォルダを state.SideOpen に覚える。もうないフォルダは外す。
func (a *App) keepSideOpen(lib string, index folderIndex, p picks) {
	var ids []string
	for id := range p {
		if _, ok := index.byID[id]; ok {
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	if a.state.SideOpen == nil {
		a.state.SideOpen = map[string][]string{}
	}
	a.state.SideOpen[lib] = ids
	a.persist()
}

func (a *App) folderRows(l *Lib, index *ui.Memo[folderIndex], open *openRows, parent string, depth int) {
	ui.For(func() []string { return index.Get().kids[parent] }, func(id string) string { return id }, func(id string) {
		kids := func() bool { return len(index.Get().kids[id]) > 0 }
		on := func() bool { return open.has(id) }
		ui.Column().Style(foldIn).Children(func() {
			a.sideFolder(l, index, id, depth, func() {
				ui.Show(kids, func() { twist(on, kidFolders, func() { open.toggle(id) }) }, noTwist)
			})
			ui.Show(func() bool { return on() && kids() }, func() {
				ui.Column().Style(foldIn).Children(func() { a.folderRows(l, index, open, id, depth+1) })
			})
		})
	})
}

func (a *App) sideFolder(l *Lib, index *ui.Memo[folderIndex], id string, depth int, mark func()) {
	w := Where{Lib: l.ID, Kind: PlaceFolder, ID: id}
	on := func() bool { return a.where.Get() == w }
	// 消えていくあいだは最後の名前と件数のまま出す
	var last Folder
	f := func() Folder {
		if x, ok := index.Get().byID[id]; ok {
			last = x
		}
		return last
	}
	over := ui.NewSignal(false)
	row := ui.Row().Style(sideRow, s.Padding(0, 8, 0, float32(8+depth*14)), s.When(on, sideRowOn), s.When(over, dropRow)).
		Label(func() string { return f().Name }).
		OnClick(func() { a.choose(w) }).
		ContextMenu(a.placeMenu(w))
	a.folderDrop(row, l.ID, id, over)
	row.Children(func() {
		mark()
		ui.Icon(icFolder).Style(sideIcon, faceMotion, s.When(on, s.TextColor(cAccentInk)))
		ui.Text(func() string { return f().Name }).Style(s.Grow(1), oneLine)
		ui.Text(func() string { return countText(f().Count) }).Style(sideCount).ContentTransition(rollText)
	})
}

// topTagCount は上位のタグの数。サブタグだけが付いている親も数える。
func topTagCount(tags []TagCount) int {
	tops := map[string]bool{}
	for _, t := range tags {
		top, _, _ := strings.Cut(t.Tag, "/")
		tops[top] = true
	}
	return len(tops)
}

func (a *App) placeRow(l *Lib, w Where, icon *ui.SVG, label string, count func() int) ui.Element {
	on := func() bool { return a.where.Get() == w }
	return ui.Row().Style(sideRow, s.When(on, sideRowOn)).Label(label).OnClick(func() { a.choose(w) }).Children(func() {
		ui.Icon(icon).Style(sideIcon, faceMotion, s.When(on, s.TextColor(cAccentInk)))
		ui.Text(label).Style(s.Grow(1), oneLine)
		ui.Text(func() string { return countText(count()) }).Style(sideCount).ContentTransition(rollText)
	})
}

// countText は件数。0 は空にする。
func countText(n int) string {
	if n <= 0 {
		return ""
	}
	return numberText(n)
}

func numberText(n int) string {
	str := strconv.Itoa(n)
	if n < 1000 {
		return str
	}
	var out []byte
	for i := range len(str) {
		if i > 0 && (len(str)-i)%3 == 0 {
			out = append(out, ',')
		}
		out = append(out, str[i])
	}
	return string(out)
}

type folderRow struct {
	F     Folder
	Depth int
	Kids  bool
}

var dropRow = s.Of(chosenFace, s.TextColor(cAccentInk), s.BorderWidth(1), s.BorderColor(cAccent))

// sideFold は lib のサイドバーの段の開閉を state.Folded に覚えるときの鍵。右の列の節と分ける。
func sideFold(lib, title string) string { return "side/" + lib + "/" + title }

// sectionHead は段の見出し。押すと段を開閉する。tools は見出しの右に置くボタン。
func (a *App) sectionHead(title string, shown *ui.Signal[bool], tools ...func()) ui.Element {
	return ui.Row().Style(sideHead, s.Cursor(s.CursorPointer)).OnClick(func() { shown.Set(!shown.Peek()) }).Children(func() {
		ui.Text(title).Style(s.Grow(1))
		ui.Box().Style(twisty, s.Opacity(0), s.GroupHover(s.Opacity(1)), s.When(shown.Get, s.Rotate(90))).Children(func() { ui.Icon(icChevR) })
		for _, tool := range tools {
			tool()
		}
	}).Group()
}
