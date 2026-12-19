package main

import (
	"runtime"
	"slices"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// visit は履歴の 1 か所。top は離れたときにいちばん上に見えていた部品の ID で、先頭を見ていたら空。
// gone はライブラリを離れたときに、その場所がもうなかったか。
type visit struct {
	where Where
	top   string
	gone  bool
}

const maxVisits = 100

// history は choose で移った場所の履歴。保存しない。
type history struct {
	visits []visit
	at     int
	// to は戻る・進むで移っているあいだの行き先の番号。ほかのときは -1
	to int
	// landing は戻る・進むで着いた場所。並びが届いて top の行まで送ったら空にする
	landing visit
	// view は見ている一覧の場所と、いちばん上に見えている部品を返す
	view    func() (Where, string)
	changed *ui.Signal[int]
}

var trail = history{to: -1, changed: ui.NewSignal(0)}

// listOf は一覧の並びの場所 of が w のものか。すべてのフォルダのページは並びに場所を持たない。
func listOf(of, w Where) bool {
	return of == w || of == Where{} && w.Kind == PlaceFolders
}

// enter は w へ移る直前に呼ぶ。離れる場所で見ていた位置を覚え、戻る・進むでなければ進む側を消して w を足す。
func (a *App) enter(w Where) {
	h := &trail
	if len(h.visits) > 0 && h.view != nil {
		v := &h.visits[h.at]
		if of, top := h.view(); listOf(of, v.where) && h.landing.where != v.where {
			v.top = top
		}
	}
	// ライブラリを離れると中身を手放すので、その前に確かめておく
	if from := a.where.Peek().Lib; from != w.Lib {
		if l := a.lib(from); l != nil {
			for i, v := range h.visits {
				if v.where.Lib == from {
					h.visits[i].gone = l.gone(v)
				}
			}
		}
	}
	if h.to >= 0 {
		h.at, h.landing = h.to, h.visits[h.to]
	} else {
		h.visits = append(h.visits[:min(h.at+1, len(h.visits))], visit{where: w})
		if n := len(h.visits) - maxVisits; n > 0 {
			h.visits = slices.Delete(h.visits, 0, n)
		}
		h.at, h.landing = len(h.visits)-1, visit{}
	}
	h.changed.Set(h.changed.Peek() + 1)
}

// gone は v のフォルダ・タグ・スマートフォルダがもうないか。中身を読んでいないあいだは、離れたときに確かめた結果を使う。
func (l *Lib) gone(v visit) bool {
	if !l.Loaded.Get() {
		return v.gone
	}
	switch v.where.Kind {
	case PlaceFolder:
		return !slices.ContainsFunc(l.Folders.Get(), func(f Folder) bool { return f.ID == v.where.ID })
	case PlaceTag:
		return l.tagCounts()[v.where.ID] == 0
	case PlaceOrphans:
		return len(l.Orphans.Get()) == 0
	case PlaceSmart:
		return l.smart(v.where.ID) == nil
	case PlaceClassify:
		return true
	}
	return false
}

// landList は一覧の並びが届いたときに、戻る・進むで着いた場所なら前に見ていた行から、ほかは先頭から見せる。
func landList[R flowRow](list *ui.ListElement[R, string], lay *ui.Memo[flow[R]], hidden func(id string) bool) {
	l := lay.Peek()
	list.ScrollTo(trail.land(l.where, l.at), s.Start)
	trail.view = func() (Where, string) {
		l := lay.Peek()
		row, _ := list.Visible()
		lead := func() string {
			if row > 0 && row < len(l.rows) {
				if ids := l.rows[row].ids(); len(ids) > 0 {
					return ids[0]
				}
			}
			return ""
		}
		if id := lead(); id != "" && hidden(id) {
			row++
		}
		return l.where, lead()
	}
}

// land は場所 of の並びで見せる行を返す。at は部品の ID のある行。
func (h *history) land(of Where, at map[string]int) int {
	to := h.landing
	if to.where == (Where{}) || len(at) == 0 || !listOf(of, to.where) {
		return 0
	}
	row, ok := at[to.top]
	if !ok {
		h.landing = visit{}
		return 0
	}
	// 送った位置が画面に出る前に並びが組み直されても、先頭に戻さない
	ui.Current().After(100*time.Millisecond, func() {
		if h.landing == to {
			h.landing = visit{}
		}
	})
	return row
}

// top は lib のフォルダのパンくずの先頭に置く場所。「すべて」と「すべてのフォルダ」のうち、最後に見ていたほう。
func (h *history) top(lib string) PlaceKind {
	for i := min(h.at, len(h.visits)-1); i >= 0 && h.visits[i].where.Lib == lib; i-- {
		if k := h.visits[i].where.Kind; k == PlaceAll || k == PlaceFolders {
			return k
		}
	}
	return PlaceAll
}

// travelTo は今の場所から d の向きにある、いま開ける最も近い場所の番号。なければ -1。
func (a *App) travelTo(d int) int {
	trail.changed.Get()
	a.libs.Get()
	cur := a.where.Get()
	for i := trail.at + d; i >= 0 && i < len(trail.visits); i += d {
		v := trail.visits[i]
		if l := a.lib(v.where.Lib); v.where != cur && l != nil && !l.Info.Get().Locked && !l.gone(v) {
			return i
		}
	}
	return -1
}

// travel は履歴を 1 つ戻る（d が -1）・進む（d が 1）。ビューアを開いているあいだは、出しているページの履歴を動かす。
func (a *App) travel(d int) {
	if a.viewer.Peek() != "" {
		if a.main.web != nil {
			a.main.web.travel(d)
		}
		return
	}
	if i := a.travelTo(d); i >= 0 {
		trail.to = i
		a.choose(trail.visits[i].where)
		trail.to = -1
	}
}

// travelKeys は戻る・進むのショートカット。マウスの戻る・進むボタンは KeyBack と KeyForward で届く。
func travelKeys(travel func(int)) {
	back, forward := func() { travel(-1) }, func() { travel(1) }
	ui.Shortcut(0, ui.KeyBack, back)
	ui.Shortcut(0, ui.KeyForward, forward)
	if runtime.GOOS == "darwin" {
		ui.Shortcut(ui.Cmd, ui.KeyBracketLeft, back)
		ui.Shortcut(ui.Cmd, ui.KeyBracketRight, forward)
	} else {
		ui.Shortcut(ui.Alt, ui.KeyLeft, back)
		ui.Shortcut(ui.Alt, ui.KeyRight, forward)
	}
}

func travelTips() (back, forward string) {
	if runtime.GOOS == "darwin" {
		return "戻る（Cmd [）", "進む（Cmd ]）"
	}
	return "戻る（Alt ←）", "進む（Alt →）"
}

func (a *App) travelButtons() {
	back, forward := travelTips()
	a.travelButton(icChevL, back, -1)
	a.travelButton(icChevR, forward, 1)
}

func (a *App) travelButton(icon *ui.SVG, tip string, d int) {
	ui.Box().Style(iconButton).Tooltip(tip).
		Disabled(func() bool { return a.travelTo(d) < 0 }).
		OnClick(func() { a.travel(d) }).
		Children(func() { ui.Icon(icon).Style(s.FontSize(16)) })
}
