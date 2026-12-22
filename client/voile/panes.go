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

// paneBox は 2 つの列にはさまれた場所。
type paneBox struct{ left, width float32 }

func (a *App) paneBox() paneBox {
	p := a.pane()
	return paneBox{left: p.left(), width: a.ctx.Size().Get().Width - p.left() - p.right()}
}

// whileLive は live のあいだだけ fn を計算し直す値。ほかの場所へ移ったページは最後の値のままにし、消えていくあいだに中の部品を並べ直さない。
func whileLive[T any](live func() bool, fn func() T) *ui.Memo[T] {
	var last T
	return ui.NewMemoFunc(func() T {
		if live() {
			last = fn()
		}
		return last
	}, nil)
}

// paneGlide は列の開閉で左右の端が動く面。一覧のように中の部品が Match で動くものは、祖先ごと動かすと 2 重にずれるので paneStill を使う。
// 幅が中身の文字で決まる部品に付けると、文字が変わるたびに幅が遅れて追いつき途中で省略されるので、残りの幅いっぱいに広げて付ける。
var paneGlide = ui.Transition{Animation: springSoft, Position: true, Width: true}

// glideOver は paneGlide の面を透明度で出し入れする。
var glideOver = s.Of(ui.Animate(&ui.Transition{Animation: springSoft, Position: true, Width: true, Opacity: true, ExitDuration: fadeQuick.Duration}),
	s.Enter(s.Opacity(0)), s.Exit(s.Opacity(0)))

// paneRow は上下に並ぶ帯を、サイドバーの右から始める。
func (a *App) paneRow() s.Attr {
	return s.Of(ui.Animate(&paneGlide), s.Dynamic(func() s.Attr { return s.Margin(0, 0, 0, a.pane().left()) }))
}

// paneFill は一覧の場所いっぱいに重ねる面を、サイドバーの右から始める。
func (a *App) paneFill() s.Attr {
	return s.Of(absFill, ui.Animate(&paneGlide), s.Dynamic(func() s.Attr { return s.Left(a.pane().left()) }))
}

// paneOver は一覧の上に重ねて出し入れする面。
func (a *App) paneOver() s.Attr { return s.Of(a.paneFill(), glideOver) }

// paneStill は中の部品を自分で並べて動かす画面。サイドバーの下まで広げて左の端を動かさず、右の端だけを右の列に合わせる。
var paneStill = s.Of(absFill, ui.Animate(&ui.Transition{Animation: springSoft, Width: true}))

// gridOf は一覧が何をどう並べているか。これが変わったらページごと入れ替える。
type gridOf struct {
	where  Where
	query  string
	sort   string
	filter *Filter
	cond   *Cond
	near   *nearby
	// nest はフォルダを格納し、場所のすぐ中のフォルダのカードと、どのカードにも入っていない項目を並べているか
	nest bool
}

// flow は幅に合わせて行に詰めた部品の並び。at は部品の ID のある行で、where は一覧の場所（アーカイブのビューアでは空）。
type flow[R flowRow] struct {
	where Where
	rows  []R
	at    map[string]int
}

type flowRow interface{ ids() []string }

// flowLine は flow の 1 行。部品は行のすぐ下に横に並べる。間に枠を挟むと、あとから加わった部品の s.Enter が働かない。
var flowLine = s.Of(s.Direction(s.Horizontal), s.Align(s.Start))

// flowRows は flow を並べる一覧に、組み直したときの動きを付ける。いちばん上に見えている部品を見えたままにする。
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
		if len(prev.rows) == 0 || first == 0 {
			landList(list, lay, hidden)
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
