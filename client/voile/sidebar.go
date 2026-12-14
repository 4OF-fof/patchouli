package main

import (
	"slices"
	"strconv"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"voile/internal/core"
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
	libHead = s.Of(rowC, s.Height(32), s.NoShrink(true), s.Gap(8), s.Padding(0, 8, 0, 10), s.Margin(6, 8, 0), s.Radius(rMd),
		s.FontSize(fsControl), s.FontWeight(s.Medium), s.TextColor(cInk), s.Cursor(s.CursorPointer), oneLine,
		s.Hover(s.Background(cHover)), ui.Animate(&ui.Transition{Animation: springLift}))
	twisty = s.Of(s.Width(12), s.FontSize(12), s.TextColor(cFaint), s.NoShrink(true), center,
		ui.Animate(&ui.Transition{Animation: springLift, Pose: true}))
	libDot = s.Of(s.Width(8), s.Height(8), s.Radius(4), s.NoShrink(true))
)

// libMark はライブラリの印。秘匿ライブラリは鍵、ほかは色の点。
func libMark(info core.Library, size float32) {
	if info.Secret {
		ui.Icon(icLock).Style(s.FontSize(size+5), s.NoShrink(true))
		return
	}
	ui.Box().Style(libDot, s.Width(size), s.Height(size), s.Radius(size/2), s.Background(libColor(info.ID)))
}

func (a *App) sidebar() {
	c := ui.Current()
	bar := c.TitleBar()
	ui.Column().Style(sideBox,
		ui.Animate(&ui.Transition{Animation: springSoft, Size: true}),
		s.Enter(s.Width(0), s.Opacity(0)), s.Exit(s.Width(0), s.Opacity(0))).Children(func() {
		ui.Box().DragWindow().Style(s.Dynamic(func() s.Attr { return s.Height(max(bar.Get().Bottom, 10)) }), s.NoShrink(true))
		ui.Box().Style(s.Padding(0, 8, 4), s.NoShrink(true)).Children(func() {
			a.searchEl = ui.SearchField(a.query).Placeholder("名前・タグ・メモで検索")
			a.searchEl.Label("検索")
			a.searchEl.Style(s.Width(s.Fill), s.Height(hControl), s.FontSize(fsControl))
		})
		ui.ScrollView().Style(s.Grow(1), s.MinHeight(0)).Children(func() {
			ui.Column().Style(s.Padding(0, 0, 16)).Children(func() {
				ui.For(a.libs, func(l *Lib) string { return l.ID }, a.libSection)
			})
		})
		ui.Box().Style(s.Height(1), s.Background(cLine), s.NoShrink(true))
		ui.Row().Style(sideRow, s.Margin(6, 8)).OnClick(func() { a.showCoreWindow("libraries") }).Children(func() {
			ui.Icon(icPlus).Style(sideIcon)
			ui.Text("ライブラリを管理").Style(s.Grow(1))
			ui.Icon(icExternal).Style(sideIcon, s.FontSize(13))
		})
	})
}

func (a *App) libSection(l *Lib) {
	toggle := func() {
		info := l.Info.Peek()
		if info.Locked {
			return
		}
		open := !l.Expanded.Peek()
		l.Expanded.Set(open)
		if open {
			a.loadLib(l)
			if a.where.Peek().Lib == "" {
				a.choose(Where{Lib: l.ID, Kind: PlaceAll})
			}
		}
		a.persist()
	}
	ui.Row().Style(libHead).Label(func() string { return l.Info.Get().Name }).OnClick(toggle).Children(func() {
		ui.Box().Style(twisty, s.Dynamic(func() s.Attr {
			if l.Expanded.Get() && !l.Info.Get().Locked {
				return s.Rotate(90)
			}
			return s.Attr{}
		})).Children(func() { ui.Icon(icChevR) })
		ui.Show(func() bool { return l.Info.Get().Secret }, func() {
			ui.Icon(icLock).Style(s.FontSize(13), s.TextColor(cMuted))
		}, func() {
			ui.Box().Style(libDot, s.Background(libColor(l.ID)))
		})
		ui.Text(func() string { return l.Info.Get().Name }).Style(s.Grow(1), oneLine)
		ui.Show(func() bool { return l.Info.Get().Locked }, func() {
			ui.Button("解除").Style(s.Height(22), s.FontSize(fsMeta)).OnClick(func() { a.showCoreWindow("libraries") })
		})
		ui.Show(func() bool { return l.Expanded.Get() && !l.Loaded.Get() && !l.Info.Get().Locked }, func() {
			ui.Spinner().Style(s.Width(12), s.Height(12))
		})
	})
	ui.Show(func() bool { return l.Expanded.Get() && l.Loaded.Get() && !l.Info.Get().Locked }, func() {
		ui.Column().Style(ui.Animate(&ui.Transition{Animation: springSoft, Size: true, Opacity: true}),
			s.Enter(s.Opacity(0), s.Height(0)), s.Exit(s.Opacity(0), s.Height(0)), s.Overflow(s.Clip)).Children(func() {
			a.placeRow(l, Where{Lib: l.ID, Kind: PlaceAll}, icGrid, "すべて", l.Count.Get)
			a.placeRow(l, Where{Lib: l.ID, Kind: PlaceUnsorted}, icInbox, "未整理", l.Unsorted.Get)
			ui.Show(func() bool { return l.Trash.Get() > 0 }, func() {
				a.placeRow(l, Where{Lib: l.ID, Kind: PlaceTrash}, icTrash, "削除済み", l.Trash.Get)
			})
			a.folderSection(l)
			a.tagSection(l)
		})
	})
}

func (a *App) placeRow(l *Lib, w Where, icon *ui.SVG, label string, count func() int) {
	on := func() bool { return a.where.Get() == w }
	ui.Row().Style(sideRow, s.When(on, sideRowOn)).Label(label).OnClick(func() { a.choose(w) }).Children(func() {
		ui.Icon(icon).Style(sideIcon, s.When(on, s.TextColor(cAccentInk)))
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
	F     core.Folder
	Depth int
	Kids  bool
}

var dropRow = s.Of(s.Background(cAccentSoft), s.TextColor(cAccentInk), s.BorderWidth(1), s.BorderColor(cAccent))

func (a *App) folderSection(l *Lib) {
	shown := ui.NewSignal(true)
	open := ui.NewSignalFunc(map[string]bool{}, nil)
	rows := ui.NewMemoFunc(func() []folderRow { return folderTree(l.Folders.Get(), open.Get()) }, func(x, y []folderRow) bool {
		return slices.EqualFunc(x, y, func(p, q folderRow) bool {
			return p.F.ID == q.F.ID && p.F.Name == q.F.Name && p.F.Count == q.F.Count && p.Depth == q.Depth && p.Kids == q.Kids
		})
	})
	ui.Show(func() bool { return len(l.Folders.Get()) > 0 }, func() {
		a.sectionHead("フォルダ", shown)
		ui.Show(shown, func() {
			ui.For(rows, func(r folderRow) string { return r.F.ID }, func(r folderRow) {
				w := Where{Lib: l.ID, Kind: PlaceFolder, ID: r.F.ID}
				on := func() bool { return a.where.Get() == w }
				over := ui.NewSignal(false)
				row := ui.Row().Style(sideRow, s.When(on, sideRowOn), s.Padding(0, 8, 0, float32(8+r.Depth*14)),
					s.Enter(s.Opacity(0), s.Y(-4)), s.Exit(s.Opacity(0)), s.When(over, dropRow)).
					Label(r.F.Name).OnClick(func() { a.choose(w) })
				a.folderDrop(row, l.ID, r.F.ID, over)
				row.Children(func() {
					ui.Box().Style(twisty, s.When(func() bool { return open.Get()[r.F.ID] }, s.Rotate(90))).
						OnClick(func() {
							m := map[string]bool{}
							for k, v := range open.Peek() {
								m[k] = v
							}
							m[r.F.ID] = !m[r.F.ID]
							open.Set(m)
						}).Children(func() {
						if r.Kids {
							ui.Icon(icChevR)
						}
					})
					ui.Icon(icFolder).Style(sideIcon, s.TextColor(cFolder))
					ui.Text(r.F.Name).Style(s.Grow(1), oneLine)
					ui.Text(countText(r.F.Count)).Style(sideCount)
				})
			})
		})
	})
}

func (a *App) tagSection(l *Lib) {
	shown := ui.NewSignal(true)
	top := ui.NewMemoFunc(func() []TagCount {
		t := l.Tags.Get()
		return t[:min(len(t), 12)]
	}, slices.Equal)
	ui.Show(func() bool { return len(l.Tags.Get()) > 0 }, func() {
		a.sectionHead("タグ", shown)
		ui.Show(shown, func() {
			ui.For(top, func(t TagCount) string { return t.Tag }, func(t TagCount) {
				w := Where{Lib: l.ID, Kind: PlaceTag, ID: t.Tag}
				on := func() bool { return a.where.Get() == w }
				ui.Row().Style(sideRow, s.When(on, sideRowOn)).Label(t.Tag).OnClick(func() { a.choose(w) }).Children(func() {
					ui.Icon(icTag).Style(sideIcon, s.When(on, s.TextColor(cAccentInk)))
					ui.Text(t.Tag).Style(s.Grow(1), oneLine)
					ui.Text(countText(t.Count)).Style(sideCount)
				})
			})
		})
	})
}

func (a *App) sectionHead(title string, shown *ui.Signal[bool]) {
	ui.Row().Style(sideHead, s.Cursor(s.CursorPointer)).OnClick(func() { shown.Set(!shown.Peek()) }).Children(func() {
		ui.Text(title).Style(s.Grow(1))
		ui.Box().Style(twisty, s.Opacity(0), s.GroupHover(s.Opacity(1)), s.When(shown.Get, s.Rotate(90))).Children(func() { ui.Icon(icChevR) })
	}).Group()
}
