package main

import (
	"maps"
	"math"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/4OF-fof/patchouli/sdk/go/core"
)

var (
	stateCard = s.Of(s.Width(380), s.Padding(28, 28, 24), s.Gap(10), s.Align(s.Center))
	stateIcon = s.Of(s.Width(56), s.Height(56), s.Radius(28), center, s.FontSize(24), s.Background(cCard), s.TextColor(cMuted))
	stateHead = s.Of(s.FontSize(fsTitle), s.FontWeight(s.Bold), s.Padding(8, 0, 0))
	stateBody = s.Of(s.FontSize(fsControl), s.TextColor(cMuted), s.TextAlign(s.Center), s.LineHeight(1.6))
)

// theme はウィンドウの配色・ツールチップ・通知の見た目を決める。
func (a *App) theme(c *ui.Context) {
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
	c.SetTooltipStyle(fadeSwap)
	toasts()
}

func (a *App) view() {
	c := ui.Current()
	a.ctx, a.main.ctx = c, c
	a.theme(c)

	viewing := ui.NewMemo(func() bool { return a.viewer.Get() != "" })
	a.cardsFly = ui.NewMemo(func() bool { return a.viewer.Get() == "" })
	a.classifyCount = ui.NewMemoFunc(a.classifyTally, maps.Equal[map[string]int])
	a.watchClassify()
	ui.Box().Style(fill).Children(func() {
		ui.Column().Style(fill).Children(func() {
			a.toolbar()
			ui.Row().Style(s.Grow(1), s.MinHeight(0), s.Align(s.Stretch)).Focusable().FocusRing(false).OnKey(a.listKeys).Children(func() {
				ui.Column().Style(s.Grow(1), s.MinWidth(0)).Children(func() {
					a.nearBar()
					a.filterBar()
					area := ui.Box().Style(s.Grow(1), s.MinHeight(0))
					area.Children(func() {
						a.body()
						a.actionBarView()
						a.dropArea(area)
					})
				})
				ui.Show(a.asideOpen, a.aside)
				a.trayLayer()
			})
		})
		ui.Show(a.sidebarOpen, a.sidebar)
		overBar(func(bar ui.TitleBar) s.Attr { return s.Left(sidebarButtonLeft(bar)) }, a.leadButtons)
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
	ui.Shortcut(ui.Cmd, ui.KeyN, a.createNote)
	ui.Shortcut(ui.Cmd|ui.Shift, ui.KeyN, a.newFolderHere)
	ui.Shortcut(ui.Cmd, ui.KeyO, a.pickImport)
	ui.Shortcut(ui.Cmd, ui.KeyB, a.toggleSidebar)
	travelKeys(a.travel)

	a.followNear()
	var cancel func()
	ui.Watch(func() listKey {
		w := a.where.Get()
		ch := 0
		if l := a.lib(w.Lib); l != nil {
			ch = l.Changed.Get()
		}
		return listKey{where: w, query: a.query.Get(), sort: a.sort.Get(), filter: a.filter.Get(), cond: a.condNow(), near: a.nearNow(), nest: a.nested(), classify: a.classifyNow(), changed: ch}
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
	a.rowHeight.Set(rowSnap(a.rowHeight.Peek() + float64(d)*rowStep))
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
	screenOrphans
	screenWarming
	screenClassifying
)

// page は一覧の場所に出すページ。これが変わると pageSwap で入れ替える。of は一覧とフォルダのページと、項目がないときの条件で、検索・並び順・フィルタ・フォルダの展開を変えたときも入れ替わる。
type page struct {
	sc    screen
	phase Phase
	where Where
	of    gridOf
}

// pageNow は今の場所のページ。並びがまだ届いていなければ ok は false で、前のページを出し続ける。
func (a *App) pageNow() (p page, ok bool) {
	if ph := a.phase.Get(); ph != PhaseReady {
		return page{sc: screenState, phase: ph}, true
	}
	w := a.where.Get()
	l := a.lib(w.Lib)
	switch {
	case l == nil:
		return page{sc: screenNoLibrary}, true
	case l.Info.Get().Locked:
		return page{sc: screenLocked, where: Where{Lib: w.Lib}}, true
	case !l.Loaded.Get() && w.Kind != PlaceTrash:
		return page{sc: screenLoading, where: Where{Lib: w.Lib}}, true
	case w.Kind == PlaceFolders && a.query.Get() == "":
		return page{sc: screenFolders, where: w, of: gridOf{where: w, nest: a.nested()}}, true
	case w.Kind == PlaceTags && a.query.Get() == "":
		return page{sc: screenTags, where: w}, true
	case w.Kind == PlaceOrphans && a.query.Get() == "":
		return page{sc: screenOrphans, where: w}, true
	case w.Kind == PlaceClassify && a.classify.Get() == nil:
		return page{sc: screenClassifying, where: w}, true
	}
	of := a.orderOf.Get()
	near := a.nearNow()
	switch {
	case near != nil && !near.done && a.nearSlow.Get():
		return page{sc: screenWarming, where: w}, true
	case of.where != w || of.near != near:
		return page{}, false
	case len(a.order.Get()) == 0 && !(of.nest && l.hasInner(w.ID)):
		return page{sc: screenEmpty, where: w, of: of}, true
	}
	return page{sc: screenGrid, where: w, of: of}, true
}

func (a *App) body() {
	var last page
	now := ui.NewMemo(func() page {
		if p, ok := a.pageNow(); ok {
			last = p
		}
		return last
	})
	ui.Box().Style(fill).Children(func() {
		ui.DynamicOn(now.Get, func(p page) {
			live := ui.NewMemo(func() bool {
				to, ok := a.pageNow()
				return ok && to == p
			})
			ui.Box().Style(absFill, pageSwap).Children(func() { a.pageView(p, live.Get) })
		})
	})
}

func (a *App) pageView(p page, live func() bool) {
	switch p.sc {
	case screenState:
		a.stateScreen(p.phase)
	case screenNoLibrary:
		a.message(icFolder, "利用できるライブラリがありません", "Patchouli のウィンドウでライブラリを作成または追加すると、ここに表示されます。", "ライブラリを管理", func() { a.showCoreWindow("libraries") })
	case screenLocked:
		a.message(icLock, "このライブラリはロックされています", "秘匿ライブラリのロック解除は Patchouli のウィンドウで行います。", "Patchouli のウィンドウを開く", func() { a.showCoreWindow("libraries") })
	case screenLoading:
		a.skeleton()
	case screenWarming:
		a.warming()
	case screenClassifying:
		a.classifying()
	case screenEmpty:
		a.emptyList(p.of)
	case screenGrid:
		a.grid(p.of, live)
	case screenFolders:
		a.foldersPage(p.of, live)
	case screenTags:
		a.tagsPage(a.lib(p.where.Lib), live)
	case screenOrphans:
		a.orphansPage(a.lib(p.where.Lib), live)
	}
}

func (a *App) message(icon *ui.SVG, head, body, action string, fn func()) {
	ui.Column().Style(a.paneFill(), center).Children(func() { notice(icon, head, body, action, fn) })
}

// notice は項目の代わりに中央に出す案内。
func notice(icon *ui.SVG, head, body, action string, fn func()) {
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
}

func (a *App) emptyList(of gridOf) {
	ui.Column().Style(a.paneFill(), center).ContextMenu(a.blankMenu).Children(func() { a.emptyNotice(of) })
}

func (a *App) emptyNotice(of gridOf) {
	w := of.where
	switch {
	case w.Kind == PlaceTrash && of.query == "":
		notice(icTrash, "削除済みの項目はありません", "", "", nil)
	case w.Kind == PlaceSmart && of.query == "" && a.draft.Peek() != nil:
		notice(icSmart, "条件に合う項目がありません", "", "条件の変更を元に戻す", func() { a.draft.Set(nil) })
	case w.Kind == PlaceSmart && of.query == "":
		notice(icSmart, "条件に合う項目がありません", "", "条件を編集", a.editSmartHere)
	case w.Kind != PlaceSmart && w.Kind != PlaceTrash && of.filter != nil:
		notice(icFilter, "条件に合う項目がありません", "", "フィルタを解除", a.clearFilter)
	case of.near != nil:
		notice(icSpark, "内容が近い項目がありません", "", "", nil)
	case of.query != "":
		notice(icSearch, "一致する項目がありません", "「"+of.query+"」に一致する項目がありません。", "", nil)
	case w.Kind == PlaceUnsorted:
		notice(icInbox, "未整理の項目はありません", "フォルダに分類されておらず、タグも付いていない項目がここに表示されます。", "", nil)
	case w.Kind == PlaceRecent:
		notice(icClock, "最近の項目はありません", "過去 7 日間に追加または更新された項目がここに表示されます。", "", nil)
	case w.Kind == PlaceFolder:
		notice(icFolder, "このフォルダは空です", "ファイルをドラッグして追加できます。", "", nil)
	case w.Kind == PlaceClassify:
		notice(icFolder, "分類する項目がありません", "", "フォルダに戻る", a.classifyFolder)
	default:
		notice(icGrid, "まだ項目がありません", "ファイルをドラッグして追加できます。", "", nil)
	}
}

func (a *App) stateScreen(p Phase) {
	ui.Column().Style(a.paneFill(), center).DragWindow().Children(func() {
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
				ui.Text("Patchouli のウィンドウに「Voile」からの接続確認を表示しています。").Style(stateBody)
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
	ui.Column().Style(a.paneFill(), s.Padding(padGrid), s.Gap(gapGrid), s.Overflow(s.Clip)).Children(func() {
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
