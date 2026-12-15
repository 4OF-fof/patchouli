package main

import (
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// pane はサイドバーと右の列の開閉。中身の並びは測った大きさではなくここから決め、列の動きと並べ直しを同じフレームで始める。
type pane struct {
	side, aside bool
}

func (p pane) left() float32 {
	if p.side {
		return wSidebar
	}
	return 0
}

func (p pane) right() float32 {
	if p.aside {
		return wDetail
	}
	return 0
}

func (a *App) pane() pane {
	return pane{side: a.sidebarOpen.Get(), aside: a.asideOpen()}
}

func (a *App) asideOpen() bool {
	return a.detail.Get() && !a.indexShown() && a.phase.Get() == PhaseReady
}

// paneWidth は 2 つの列にはさまれた場所の幅。
func (a *App) paneWidth() float32 {
	p := a.pane()
	return a.ctx.Size().Get().Width - p.left() - p.right()
}

// paneGlide は列の開閉で左右の端が動く面。一覧のように中の部品が Match で動くものは、祖先ごと動かすと 2 重にずれるので paneStill を使う。
// 幅が中身の文字で決まる部品に付けると、文字が変わるたびに幅が遅れて追いつき途中で省略されるので、残りの幅いっぱいに広げて付ける。
var paneGlide = ui.Transition{Animation: springSoft, Position: true, Width: true}

// paneRow は上下に並ぶ帯を、サイドバーの右から始める。
func (a *App) paneRow() s.Attr {
	return s.Of(ui.Animate(&paneGlide), s.Dynamic(func() s.Attr { return s.Margin(0, 0, 0, a.pane().left()) }))
}

// paneFill は一覧の場所いっぱいに重ねる面を、サイドバーの右から始める。
func (a *App) paneFill() s.Attr {
	return s.Of(absFill, ui.Animate(&paneGlide), s.Dynamic(func() s.Attr { return s.Left(a.pane().left()) }))
}

// paneScreen は一覧の場所に出す画面。透明度で入れ替える。
func (a *App) paneScreen() s.Attr {
	t := paneGlide
	t.Opacity, t.ExitDuration = true, fadeQuick.Duration
	return s.Of(a.paneFill(), ui.Animate(&t), s.Enter(s.Opacity(0)), s.Exit(s.Opacity(0)))
}

// paneStill は中の部品を自分で並べて動かす画面。サイドバーの下まで広げて左の端を動かさず、右の端だけを右の列に合わせる。
var paneStill = s.Of(absFill, ui.Animate(&ui.Transition{Animation: springSoft, Width: true, Opacity: true, ExitDuration: fadeQuick.Duration}),
	s.Enter(s.Opacity(0)), s.Exit(s.Opacity(0)))

// gridOf は一覧が何をどう並べているか。これが変わったら先頭から見せる。
type gridOf struct {
	where  Where
	query  string
	sort   string
	filter *Filter
}

// flow は幅に合わせて行に詰めた部品の並び。at は部品の ID のある行。
type flow[R flowRow] struct {
	of   gridOf
	rows []R
	at   map[string]int
}

type flowRow interface{ ids() []string }

// flowRows は flow を並べる一覧に、組み直したときの動きを付ける。いちばん上に見えている部品を見えたままにし、並べるものが変わったら先頭に戻す。
// el は部品の ID から画面の部品を引く。
func flowRows[R flowRow](list *ui.ListElement[R, string], lay *ui.Memo[flow[R]], el func(id string) ui.Element) {
	// 見えている範囲の外にも行を作っておき、列の開閉で見えるようになる部品も前の位置から動かす
	list.Overscan(4).MoveAnimation(springFly)
	// 送らずに何度も開閉したとき、行の先頭の部品を選び直して少しずつずれないよう、残した部品を覚えておく
	kept, keptRow := "", 0
	hidden := func(id string) bool {
		e := el(id)
		if !e.Valid() {
			return false
		}
		b := e.Bounds()
		return b.Y+b.H/2 < list.Bounds().Y
	}
	ui.WatchFunc(lay.Get, func(l, prev flow[R]) {
		first, _ := list.Visible()
		if len(prev.rows) == 0 || l.of != prev.of || first == 0 {
			list.ScrollTo(0, s.Start)
			return
		}
		if first != keptRow {
			kept = ""
		}
		if kept == "" && first < len(prev.rows) {
			if ids := prev.rows[first].ids(); len(ids) > 0 && hidden(ids[0]) {
				first++
			}
		}
		for i := first; i < len(prev.rows) && kept == ""; i++ {
			for _, id := range prev.rows[i].ids() {
				if _, ok := l.at[id]; ok {
					kept = id
					break
				}
			}
		}
		if i, ok := l.at[kept]; ok {
			keptRow = i
			list.ScrollTo(i, s.Start)
		}
	}, nil)
}
