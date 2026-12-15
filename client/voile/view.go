package main

import (
	"math"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/4OF-fof/patchouli/sdk/go/core"
)

var (
	mainPane  = s.Of(s.Grow(1), s.MinWidth(0), s.Background(cPaper))
	stateCard = s.Of(s.Width(380), s.Padding(28, 28, 24), s.Gap(10), s.Align(s.Center),
		ui.Animate(&ui.Transition{Animation: springSoft, AfterExits: true, ExitDuration: 140 * time.Millisecond}),
		s.Enter(s.Opacity(0), s.Y(10)), s.Exit(s.Opacity(0), s.Y(-6)))
	stateIcon = s.Of(s.Width(56), s.Height(56), s.Radius(28), center, s.FontSize(24), s.Background(cCard), s.TextColor(cMuted))
	stateHead = s.Of(s.FontSize(fsTitle), s.FontWeight(s.Bold), s.Padding(8, 0, 0))
	stateBody = s.Of(s.FontSize(fsControl), s.TextColor(cMuted), s.TextAlign(s.Center), s.LineHeight(1.6))
)

func (a *App) view() {
	c := ui.Current()
	a.ctx = c
	c.SetThemes(lightTheme, darkTheme)
	ui.Watch(a.appearance.Get, func(v, _ Appearance) {
		switch v {
		case AppearanceLight:
			c.SetTheme(lightTheme)
		case AppearanceDark:
			c.SetTheme(darkTheme)
		default:
			c.SetTheme(nil)
		}
	})
	c.Root().Style(s.Background(cPaper))
	ui.ToastViewport(func(v ui.Element) {
		v.Style(s.Position(s.Absolute), s.Top(hToolbar+12), s.Right(16), s.Align(s.End), s.Reverse(true))
	})

	viewing := ui.NewMemo(func() bool { return a.viewer.Get() != "" })
	a.staged = ui.NewMemo(func() string {
		if a.stageReady.Get() {
			return a.viewer.Get()
		}
		return ""
	})
	a.cardsFly = ui.NewMemo(func() bool { return a.staged.Get() == "" })
	ui.Box().Style(fill).Children(func() {
		ui.Row().Style(fill, s.Align(s.Stretch)).Children(func() {
			ui.Show(a.sidebarOpen, a.sidebar)
			ui.Column().Style(mainPane).Children(func() {
				a.toolbar()
				ui.Row().Style(s.Grow(1), s.MinHeight(0), s.Align(s.Stretch)).Children(func() {
					ui.Column().Style(s.Grow(1), s.MinWidth(0)).Children(func() {
						area := ui.Box().Style(s.Grow(1), s.MinHeight(0))
						area.Children(func() {
							a.body()
							a.actionBarView()
							a.dropArea(area)
						})
						a.statusbar()
					})
					ui.Show(func() bool { return a.detail.Get() && !a.indexShown() && a.phase.Get() == PhaseReady }, a.aside)
				})
			})
		})
		overBar(func(bar ui.TitleBar) s.Attr { return s.Left(sidebarButtonLeft(bar)) }, a.sidebarButton)
		ui.Show(viewing, a.viewerLayer)
	})
	a.settingsDialog()
	a.dialogsView()
	a.tagPopover()

	ui.Shortcut(ui.Cmd, ui.KeyF, func() {
		if a.searchEl != nil {
			a.searchEl.Focus()
		}
	})
	ui.Shortcut(ui.Cmd, ui.KeyEqual, func() { a.zoom(1) })
	ui.Shortcut(ui.Cmd, ui.KeyMinus, func() { a.zoom(-1) })
	ui.Shortcut(ui.Cmd, ui.KeyComma, func() { a.settingsOpen.Set(true) })
	ui.Shortcut(ui.Cmd, ui.KeyZ, a.undo)
	ui.Shortcut(ui.Cmd, ui.KeyO, a.pickImport)
	ui.Shortcut(ui.Cmd, ui.KeyB, a.toggleSidebar)

	var cancel func()
	ui.Watch(func() listKey {
		w := a.where.Get()
		ch := 0
		if l := a.lib(w.Lib); l != nil {
			ch = l.Changed.Get()
		}
		return listKey{where: w, query: a.query.Get(), sort: a.sort.Get(), changed: ch}
	}, func(k, prev listKey) {
		if cancel != nil {
			cancel()
			cancel = nil
		}
		if k.query != prev.query && k.where == prev.where {
			cancel = c.After(140*time.Millisecond, func() { a.relist(a.listKey()) })
			return
		}
		a.relist(k)
	})
	go a.connect()
}

func (a *App) zoom(d int) {
	h := a.rowHeight.Peek() + float64(d)*30
	a.rowHeight.Set(math.Max(80, math.Min(h, 320)))
	a.persist()
}

type screen int

const (
	screenState screen = iota
	screenNoLibrary
	screenLocked
	screenLoading
	screenEmpty
	screenGrid
	screenFolders
	screenTags
)

func (a *App) body() {
	scr := ui.NewMemo(func() screen {
		if a.phase.Get() != PhaseReady {
			return screenState
		}
		w := a.where.Get()
		l := a.lib(w.Lib)
		switch {
		case l == nil:
			return screenNoLibrary
		case l.Info.Get().Locked:
			return screenLocked
		case !l.Loaded.Get() && w.Kind != PlaceTrash:
			return screenLoading
		case w.Kind == PlaceFolders && a.query.Get() == "":
			return screenFolders
		case w.Kind == PlaceTags && a.query.Get() == "":
			return screenTags
		case len(a.order.Get()) == 0 && !a.listing.Get():
			return screenEmpty
		}
		return screenGrid
	})
	ui.DynamicOn(scr.Get, func(sc screen) {
		switch sc {
		case screenState:
			ui.DynamicOn(a.phase.Get, a.stateScreen)
		case screenNoLibrary:
			a.message(icFolder, "利用できるライブラリがありません", "Patchouli のウィンドウでライブラリを作成または追加すると、ここに表示されます。", "ライブラリを管理", func() { a.showCoreWindow("libraries") })
		case screenLocked:
			a.message(icLock, "このライブラリはロックされています", "秘匿ライブラリの解除は Patchouli のウィンドウで行います。", "Patchouli のウィンドウを開く", func() { a.showCoreWindow("libraries") })
		case screenLoading:
			a.skeleton()
		case screenEmpty:
			a.emptyList()
		case screenGrid:
			a.grid()
		case screenFolders:
			ui.DynamicOn(a.curLib, a.foldersPage)
		case screenTags:
			ui.DynamicOn(a.curLib, a.tagsPage)
		}
	})
}

func (a *App) message(icon *ui.SVG, head, body, action string, fn func()) {
	ui.Column().Style(absFill, center).Children(func() {
		ui.Column().Style(stateCard).Children(func() {
			ui.Box().Style(stateIcon).Children(func() { ui.Icon(icon) })
			ui.Text(head).Style(stateHead)
			if body != "" {
				ui.Text(body).Style(stateBody)
			}
			if action != "" {
				ui.Row().Style(s.Padding(10, 0, 0)).Children(func() { ui.Button(action).OnClick(fn) })
			}
		})
	})
}

func (a *App) emptyList() {
	w := a.where.Peek()
	switch {
	case a.query.Peek() != "":
		a.message(icSearch, "一致する項目がありません", "「"+a.query.Peek()+"」に一致する項目がありません。", "", nil)
	case w.Kind == PlaceTrash:
		a.message(icTrash, "削除済みの項目はありません", "", "", nil)
	case w.Kind == PlaceUnsorted:
		a.message(icInbox, "未整理の項目はありません", "フォルダにもタグにも入っていない項目がここに表示されます。", "", nil)
	case w.Kind == PlaceFolder:
		a.message(icFolder, "このフォルダは空です", "ファイルをドラッグして追加できます。", "", nil)
	default:
		a.message(icGrid, "まだ項目がありません", "ファイルをドラッグして追加できます。", "", nil)
	}
}

func (a *App) stateScreen(p Phase) {
	ui.Column().Style(absFill, center).DragWindow().Children(func() {
		ui.Column().Style(stateCard).Children(func() {
			switch p {
			case PhaseConnecting, PhaseStarting:
				ui.Box().Style(stateIcon, s.Background(s.Transparent)).Children(func() { ui.Spinner().Style(s.Width(24), s.Height(24)) })
				if p == PhaseStarting {
					ui.Text("コアを起動しています").Style(stateHead)
				} else {
					ui.Text("コアに接続しています").Style(stateHead)
				}
				ui.Text(core.PipeName()).Style(stateBody)
			case PhaseWaiting:
				pulseRing()
				ui.Text("接続の許可を待っています").Style(stateHead)
				ui.Text("Patchouli のウィンドウに「Voile」からの接続の確認を表示しています。").Style(stateBody)
			case PhaseStopped:
				ui.Box().Style(stateIcon, s.TextColor(cFolder)).Children(func() { ui.Icon(icPlug) })
				ui.Text("コアが停止しています").Style(stateHead)
				ui.Text(a.problem).Style(stateBody)
				ui.Row().Style(s.Padding(10, 0, 0)).Children(func() {
					ui.PrimaryButton("コアを起動").OnClick(a.restart)
				})
			case PhaseMissing:
				ui.Box().Style(stateIcon, s.TextColor(cDanger)).Children(func() { ui.Icon(icAlert) })
				ui.Text("Patchouli のコアが見つかりません").Style(stateHead)
				ui.Text("Voile は Patchouli のコアに接続して動作します。").Style(stateBody)
				ui.Row().Style(s.Padding(10, 0, 0)).Children(func() { ui.Button("再試行").OnClick(a.restart) })
			case PhaseDenied:
				ui.Box().Style(stateIcon, s.TextColor(cFolder)).Children(func() { ui.Icon(icKey) })
				ui.Text("接続が許可されませんでした").Style(stateHead)
				ui.Text(a.problem).Style(stateBody)
				ui.Row().Style(s.Padding(10, 0, 0)).Children(func() { ui.Button("再接続").OnClick(a.restart) })
			case PhaseFailed:
				ui.Box().Style(stateIcon, s.TextColor(cDanger)).Children(func() { ui.Icon(icAlert) })
				ui.Text("コアへの接続に失敗しました").Style(stateHead)
				ui.Text(a.problem).Style(stateBody)
				ui.Row().Style(s.Padding(10, 0, 0)).Children(func() { ui.Button("再接続").OnClick(a.restart) })
			}
		})
	})
}

func pulseRing() {
	wave := ui.Loop(1800*time.Millisecond, ui.EaseOut)
	ui.Box().Style(s.Width(56), s.Height(56), center).Children(func() {
		for _, delay := range []float32{0, 0.5} {
			ui.Box().Style(absFill, s.Radius(28), s.BorderWidth(2), s.BorderColor(cAccent),
				ui.LivePose(func() s.Transform { return s.Transform{Scale: 0.7 + 0.7*phase(wave.Get(), delay)} }),
				ui.LiveOpacity(func() float32 { return 0.7 * (1 - phase(wave.Get(), delay)) }))
		}
		ui.Box().Style(stateIcon, s.Background(cAccentSoft), s.TextColor(cAccentInk)).Children(func() { ui.Icon(icKey) })
	})
}

func phase(t, delay float32) float32 {
	t += delay
	if t >= 1 {
		t--
	}
	return t
}

// skeleton は一覧を受け取るまでの骨組み。明るさの波を左上から右下へ流す。
func (a *App) skeleton() {
	wave := ui.Loop(1400*time.Millisecond, ui.Linear)
	widths := [][]float32{{1.5, 1, 1.33, 0.8, 1.5}, {1, 1.78, 0.75, 1.33}, {1.33, 1, 1.5, 1, 1.2}, {0.8, 1.5, 1.33, 1.78}}
	ui.Column().Style(absFill, s.Padding(padGrid), s.Gap(gapGrid), s.Overflow(s.Clip),
		ui.Animate(&ui.Transition{Animation: fadeQuick}), s.Enter(s.Opacity(0)), s.Exit(s.Opacity(0))).Children(func() {
		for r, row := range widths {
			ui.Row().Style(s.Height(rowTarget), s.Gap(gapGrid), s.NoShrink(true)).Children(func() {
				for i, w := range row {
					d := float32(r)*0.12 + float32(i)*0.07
					ui.Box().Style(s.Grow(w), s.Radius(rMd), s.Background(cCard),
						ui.LiveOpacity(func() float32 {
							t := phase(wave.Get(), 1-d)
							return 0.55 + 0.45*float32(math.Sin(float64(t)*math.Pi))
						}))
				}
			})
		}
	})
}
