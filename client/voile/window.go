package main

import (
	"runtime"
	"slices"

	"github.com/egoist/mygo"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/4OF-fof/patchouli/sdk/go/core"
)

// newWindow は Voile のウィンドウを開く。どのウィンドウもここから開く。
// Windows では最大化した普通のウィンドウに G-SYNC が働き、画面が動くたびにリフレッシュレートが変わってちらつく。透過のウィンドウなら働かないので地を不透明に塗ったまま透過で開く。
func newWindow(opts mygo.WindowOptions) *mygo.Window {
	opts.TitleBarStyle, opts.TitleBarHeight = mygo.TitleBarHidden, hToolbar
	opts.Transparent = runtime.GOOS == "windows"
	return mygo.NewWindow(opts)
}

// viewerWindow は項目を 1 つずつ出すだけの別ウィンドウ。開いたときの並びを持ち、元のウィンドウで場所を移っても前後へ送れる。
type viewerWindow struct {
	a    *App
	win  *mygo.Window
	vs   *viewerState
	cur  *ui.Signal[*Item]
	list []*Item
}

// openWindow は it を新しいウィンドウのビューアで開く。
func (a *App) openWindow(it *Item) {
	if it.Trashed {
		return
	}
	w := a.newViewerWindow(it)
	width, height := windowSize(it.Data.Peek())
	opts := mygo.WindowOptions{
		Title: titleOf(it.Data.Peek()), Width: width, Height: height, MinWidth: 420, MinHeight: 320,
		Content: ui.View(w.view),
	}
	if at, ok := w.place(width, height); ok {
		opts.Position = &at
	}
	w.win = newWindow(opts)
	w.win.OnClosed(func() {
		a.windows = slices.DeleteFunc(a.windows, func(o *viewerWindow) bool { return o == w })
	})
	followFull(w.win, w.vs.viewHost)
	a.windows = append(a.windows, w)
	a.requestWork(it.Lib, []string{it.ID}, "high")
}

func (a *App) newViewerWindow(it *Item) *viewerWindow {
	list := a.order.Peek()
	if a.viewer.Peek() != "" {
		list = a.viewList.Peek()
	}
	w := &viewerWindow{a: a, vs: newViewerState(stagePad{x: 12, bottom: 12}), cur: ui.NewSignal(it), list: slices.Clone(list)}
	w.vs.window = func() *mygo.Window { return w.win }
	w.vs.current = w.cur.Get
	w.vs.open = func(id string) {
		if it := a.item(id); it != nil {
			w.vs.dir.Set(0)
			w.cur.Set(it)
		}
	}
	return w
}

// closeWindows はメインのウィンドウを閉じるときに、別ウィンドウのビューアも閉じる。
func (a *App) closeWindows() {
	for _, w := range slices.Clone(a.windows) {
		w.win.Close()
	}
}

// windowSize は項目が余白なしで収まるウィンドウの大きさ。
func windowSize(d core.Item) (w, h int) {
	switch kindOf(d) {
	case KindImage, KindVideo:
		_, _, fw, fh := fitIn(ui.Size{Width: 1120, Height: 720}, aspectOf(d))
		if kindOf(d) == KindVideo {
			fh += hTransport + 12
		}
		return int(fw) + 24, int(fh) + hToolbar + 12
	case KindNote:
		return 840, 820
	}
	if isShortcut(d) && canOpen(d.URL) {
		if youtubeID(d.URL) != "" {
			return 1120 + 24, 630 + hToolbar + 12
		}
		return 1120, 820
	}
	return 640, 560
}

// place は新しいウィンドウの位置。メインのウィンドウの中央から、開いている数だけずらす。
func (w *viewerWindow) place(width, height int) (mygo.Point, bool) {
	if mainWindow == nil {
		return mygo.Point{}, false
	}
	m := mainWindow.Bounds()
	area := mygo.Screen.DisplayMatching(m).WorkArea
	if area.Width == 0 {
		return mygo.Point{}, false
	}
	step := 32 * (len(w.a.windows) % 8)
	return inside(area, mygo.Rectangle{X: m.X + (m.Width-width)/2 + step, Y: m.Y + (m.Height-height)/2 + step, Width: width, Height: height}), true
}

func (w *viewerWindow) step(d int) {
	if next := w.stepTo(d); next != nil {
		w.vs.dir.Set(d)
		w.cur.Set(next)
		w.a.requestWork(next.Lib, []string{next.ID}, "high")
	}
}

// stepTo は出している項目から d の向きに送る先。なければ nil。
func (w *viewerWindow) stepTo(d int) *Item {
	cur := w.cur.Get()
	i := slices.IndexFunc(w.list, func(it *Item) bool { return it.ID == cur.ID })
	for j := i + d; i >= 0 && j >= 0 && j < len(w.list); j += d {
		if next := w.list[j]; !w.gone(next) {
			return next
		}
	}
	return nil
}

// gone は it が削除されたか。ほかのライブラリに移っている間は中身を手放しているので、わからないものは残っているとみなす。
func (w *viewerWindow) gone(it *Item) bool {
	l := w.a.lib(it.Lib)
	return l == nil || l.Loaded.Peek() && l.items[it.ID] == nil
}

// over は出している項目をもう出せないか。ライブラリがロックされたか、秘匿ライブラリのコアが止まったか、項目が削除された。
func (w *viewerWindow) over() bool {
	it := w.cur.Get()
	w.a.libs.Get()
	l := w.a.lib(it.Lib)
	if l == nil {
		return true
	}
	info := l.Info.Get()
	l.Loaded.Get()
	l.Changed.Get()
	return info.Locked || info.Secret && w.a.phase.Get() != PhaseReady || w.gone(it)
}

func (w *viewerWindow) view() {
	a, c := w.a, ui.Current()
	w.vs.ctx = c
	a.theme(c)
	ui.Watch(w.over, func(over, _ bool) {
		if over {
			c.Post(w.win.Close)
		}
	})
	ui.Watch(func() string { return titleOf(w.cur.Get().Data.Get()) }, func(name, _ string) {
		if w.win != nil {
			w.win.SetTitle(name)
		}
	})
	a.readAhead(w.vs, func() ([]*Item, int) {
		cur := w.cur.Get()
		return w.list, slices.IndexFunc(w.list, func(it *Item) bool { return it.ID == cur.ID })
	})
	root := ui.Column().Style(fill, s.Background(w.vs.ground), ui.Animate(&ui.Transition{Animation: fadeQuick, Colors: true})).Focusable().FocusRing(false).OnKey(w.key)
	w.vs.home = root
	root.Children(func() {
		ui.Show(func() bool { return !w.vs.bare() }, w.bar)
		stage := ui.Box().Style(s.Grow(1), s.MinHeight(0), s.Width(s.Fill), s.Overflow(s.Clip)).Group()
		w.vs.fill(stage, w.step, func(d int) bool { return w.stepTo(d) != nil }, func() {
			ui.DynamicOn(w.cur.Get, func(it *Item) { a.media(it, w.vs) })
		})
	})
	ui.Shortcut(ui.Cmd, ui.KeyW, func() { w.win.Close() })
	travelKeys(func(d int) {
		if w.vs.web != nil {
			w.vs.web.travel(d)
		}
	})
	root.Focus()
}

func (w *viewerWindow) bar() {
	bar := ui.Current().TitleBar()
	ui.Row().DragWindow().Style(viewerTop, s.Dynamic(func() s.Attr {
		b := bar.Get()
		return s.Padding(0, b.Right+12, 0, b.Left+16)
	})).Children(func() {
		headRow(w.cur.Get, func(it *Item) {
			ui.Row().Style(titleLine).Children(func() {
				ui.Text(func() string { return titleOf(it.Data.Get()) }).Style(titleText, s.MinWidth(0))
				i := slices.IndexFunc(w.list, func(o *Item) bool { return o.ID == it.ID })
				if i >= 0 && len(w.list) > 1 {
					ui.Text(countText(i+1)+" / "+countText(len(w.list))).Style(crumbText, s.NoShrink(true), s.Padding(0, 0, 0, 2))
				}
			})
		})
	})
}

func (w *viewerWindow) key(ev ui.KeyEvent) bool {
	if ev.Mods&(ui.Alt|ui.Cmd) != 0 {
		return false
	}
	if w.vs.writing() {
		return w.vs.stopWriting(ev)
	}
	w.vs.held(ev)
	if w.vs.itemKey(ev) {
		return true
	}
	switch ev.Key {
	case ui.KeyEscape:
		w.win.Close()
	case ui.KeyLeft:
		w.step(-1)
	case ui.KeyRight:
		w.step(1)
	default:
		return false
	}
	return true
}
