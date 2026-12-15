package main

import (
	"strconv"
	"strings"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

var (
	sideBox = s.Of(s.Width(wSidebar), s.NoShrink(true), s.Background(cSide), s.BorderWidth(0, 1, 0, 0), s.BorderColor(cLine))
	sideRow = s.Of(rowC, s.Height(hSideRow), s.NoShrink(true), s.Gap(8), s.Padding(0, 8), s.Margin(0, 8), s.Radius(rMd),
		s.FontSize(fsControl), s.TextColor(cInk2), s.Cursor(s.CursorPointer), oneLine,
		s.Hover(s.Background(cHover), s.TextColor(cInk)), s.Pressed(s.Scale(0.99)),
		ui.Animate(&ui.Transition{Animation: springLift}))
	sideRowOn = s.Of(s.Background(cAccentSoft), s.TextColor(cInk), s.Hover(s.Background(cAccentSoft)))
	sideIcon  = s.Of(s.FontSize(15), s.TextColor(cMuted), s.NoShrink(true))
	sideCount = s.Of(s.FontSize(fsTiny), s.TextColor(cMuted), s.NoShrink(true))
	sideHead  = s.Of(rowC, s.Height(hSideRow), s.NoShrink(true), s.Gap(4), s.Padding(0, 8, 0, 16), s.Margin(8, 0, 0),
		s.FontSize(fsTiny), s.FontWeight(s.Bold), s.TextColor(cMuted), s.LetterSpacing(0.4))
	libSwitch = s.Of(sideRow, s.Height(32), s.Margin(0), s.Grow(1), s.MinWidth(0), s.TextColor(cInk), s.FontWeight(s.Medium))
	twisty    = s.Of(s.Width(12), s.FontSize(12), s.TextColor(cFaint), s.NoShrink(true), center,
		ui.Animate(&ui.Transition{Animation: springLift, Pose: true}))
	libDot = s.Of(s.Width(8), s.Height(8), s.Radius(4), s.NoShrink(true))
)

func (a *App) sidebar() {
	c := ui.Current()
	bar := c.TitleBar()
	ui.Column().Style(sideBox,
		ui.Animate(&ui.Transition{Animation: springSoft, Size: true}),
		s.Enter(s.Width(0), s.Opacity(0)), s.Exit(s.Width(0), s.Opacity(0))).Children(func() {
		// 窓のボタンが左にある（macOS）ときは、その右に開閉のボタンを置く
		ui.Row().DragWindow().Style(rowC, s.Height(hToolbar), s.NoShrink(true), s.Dynamic(func() s.Attr {
			return s.Padding(0, 8, 0, max(8, bar.Get().Left))
		})).Children(func() {
			a.sidebarButton()
		})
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

// sidebarButton はサイドバーを開閉する。開いているときはサイドバーの上端、閉じているときは上の帯の左端に置く。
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
	ui.Row().Style(libSwitch).Label("ライブラリを切り替え").Tooltip("ライブラリを切り替え").Menu(a.libMenu).Children(func() {
		ui.DynamicOn(a.curLib, func(l *Lib) {
			if l == nil {
				ui.Icon(icFolder).Style(sideIcon)
				ui.Text("ライブラリなし").Style(s.Grow(1), s.TextColor(cMuted), oneLine)
				return
			}
			ui.Show(func() bool { return l.Info.Get().Secret }, func() {
				ui.Icon(icLock).Style(s.FontSize(13), s.TextColor(cMuted), s.NoShrink(true))
			}, func() {
				ui.Box().Style(libDot, s.Background(libColor(l.ID)))
			})
			ui.Text(func() string { return l.Info.Get().Name }).Style(s.Grow(1), oneLine)
			ui.Show(func() bool { return !l.Loaded.Get() && !l.Info.Get().Locked }, func() {
				ui.Spinner().Style(s.Width(12), s.Height(12))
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
		ui.Column().Style(ui.Animate(&ui.Transition{Animation: springSoft, Opacity: true}),
			s.Enter(s.Opacity(0)), s.Exit(s.Opacity(0))).Children(func() {
			a.placeRow(l, Where{Lib: l.ID, Kind: PlaceAll}, icGrid, "すべて", l.Count.Get)
			a.placeRow(l, Where{Lib: l.ID, Kind: PlaceUnsorted}, icInbox, "未整理", l.Unsorted.Get)
			a.placeRow(l, Where{Lib: l.ID, Kind: PlaceFolders}, icFolder, "すべてのフォルダ", func() int { return len(l.Folders.Get()) })
			a.placeRow(l, Where{Lib: l.ID, Kind: PlaceTags}, icTag, "すべてのタグ", func() int { return topTagCount(l.Tags.Get()) })
			ui.Show(func() bool { return l.Trash.Get() > 0 }, func() {
				a.placeRow(l, Where{Lib: l.ID, Kind: PlaceTrash}, icTrash, "削除済み", l.Trash.Get)
			})
			a.pinSection(l)
		})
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

func (a *App) placeRow(l *Lib, w Where, icon *ui.SVG, label string, count func() int) {
	on := func() bool { return a.where.Get() == w }
	tint := s.When(on, s.TextColor(cAccentInk))
	if w.Kind == PlaceFolders {
		tint = s.TextColor(cFolder)
	}
	ui.Row().Style(sideRow, s.When(on, sideRowOn)).Label(label).OnClick(func() { a.choose(w) }).Children(func() {
		ui.Icon(icon).Style(sideIcon, tint)
		ui.Text(label).Style(s.Grow(1), oneLine)
		ui.Text(func() string { return countText(count()) }).Style(sideCount)
	})
}

func countText(n int) string {
	if n <= 0 {
		return ""
	}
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

var dropRow = s.Of(s.Background(cAccentSoft), s.TextColor(cAccentInk), s.BorderWidth(1), s.BorderColor(cAccent))

func (a *App) sectionHead(title string, shown *ui.Signal[bool]) {
	ui.Row().Style(sideHead, s.Cursor(s.CursorPointer)).OnClick(func() { shown.Set(!shown.Peek()) }).Children(func() {
		ui.Text(title).Style(s.Grow(1))
		ui.Box().Style(twisty, s.Opacity(0), s.GroupHover(s.Opacity(1)), s.When(shown.Get, s.Rotate(90))).Children(func() { ui.Icon(icChevR) })
	}).Group()
}
