package main

import (
	"maps"
	"slices"
	"strings"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// openRows は階層の一覧で開いている行。key ごとに、Voile を閉じるまで覚える。
type openRows struct {
	a   *App
	key string
	now *ui.Signal[picks]
	// keep は開閉が変わるたびに呼ぶ。閉じたあとも残す一覧で使う
	keep func(picks)
}

// openRows は key の開いている行。also の行も開いておく。
func (a *App) openRows(key string, also []string) *openRows {
	a.opened[key] = a.opened[key].with(also)
	return &openRows{a: a, key: key, now: ui.NewSignalFunc(a.opened[key], nil)}
}

func (o *openRows) set(p picks) {
	if maps.Equal(p, o.now.Peek()) {
		return
	}
	o.now.Set(p)
	o.a.opened[o.key] = p
	if o.keep != nil {
		o.keep(p)
	}
}

func (o *openRows) has(id string) bool { return o.now.Get()[id] }

func (o *openRows) reveal(ids []string) { o.set(o.now.Peek().with(ids)) }

func (o *openRows) toggle(id string) {
	now := o.now.Peek()
	if !now[id] {
		o.reveal([]string{id})
		return
	}
	p := maps.Clone(now)
	delete(p, id)
	o.set(p)
}

// with は ids を足した写しを返す。
func (p picks) with(ids []string) picks {
	out := make(picks, len(p)+len(ids))
	maps.Copy(out, p)
	for _, id := range ids {
		out[id] = true
	}
	return out
}

// twist は子のある行の頭で子を開閉する矢印。kids は子の呼び名。押しても行を押したことにはしない。
func twist(on func() bool, kids string, toggle func()) {
	ui.Box().Style(tagKids, s.When(on, s.Rotate(90))).
		Tooltip(func() string {
			if on() {
				return kids + "を閉じる"
			}
			return kids + "を表示"
		}).
		OnPointer(func(ui.PointerEvent) {}).
		OnClick(toggle).Children(func() { ui.Icon(icChevR) })
}

func noTwist() { ui.Box().Style(tagMark) }

// twist に渡す子の呼び名
const (
	kidFolders = "サブフォルダ"
	kidTags    = "サブタグ"
)

// checked は続けて選べる行の印。
type checked int

const (
	checkNone checked = iota
	checkOn
	// checkPart は一部の項目だけか、内側の行だけを選んでいる
	checkPart
	// checkUnder は外側の行を選んでいて、それに含まれる
	checkUnder
)

func checkMark(state func() checked) {
	ui.Box().Style(checkBox, s.When(func() bool { return state() != checkNone }, checkBoxOn),
		s.When(func() bool { return state() == checkUnder }, s.Opacity(0.45))).Children(func() {
		ui.DynamicOn(func() *ui.SVG {
			switch state() {
			case checkNone:
				return nil
			case checkPart:
				return icMinus
			}
			return icCheck
		}, func(i *ui.SVG) {
			if i != nil {
				ui.Icon(i).Style(popIn)
			}
		})
	})
}

// treeTop はいちばん外側の候補の up。空の文字は「フォルダなし」の値なので使えない。
const treeTop = "\x00"

// treeNode は階層のある候補。up は外側の候補の value、path は外側から並べた名前で、検索と読み上げに使う。
type treeNode struct {
	value, up   string
	label, path string
	n           int
}

// pickTree は候補を外側の候補ごとにまとめたもの。兄弟は渡した順に並ぶ。
type pickTree struct {
	at   map[string]treeNode
	kids map[string][]string
}

func newPickTree(nodes []treeNode) pickTree {
	t := pickTree{at: make(map[string]treeNode, len(nodes)), kids: map[string][]string{}}
	for _, n := range nodes {
		t.at[n.value] = n
		t.kids[n.up] = append(t.kids[n.up], n.value)
	}
	return t
}

// outer は v の外側の候補を、内側から順に返す。
func (t pickTree) outer(v string) []string {
	var out []string
	for n, ok := t.at[v]; ok && n.up != treeTop; n, ok = t.at[n.up] {
		out = append(out, n.up)
	}
	return out
}

// treeRow は一覧の 1 行。数は選ぶたびに変わり、行に入れると作り直されるので、treeView の note で引く。deep は階層のある一覧で、矢印の場所を空けるか。
type treeRow struct {
	value, label, path string
	depth              int
	kids, deep         bool
}

// rows は open の候補を開いた並び。q があれば、path に q を含む候補とその外側だけを、すべて開いて並べる。
func (t pickTree) rows(open picks, q string) []treeRow {
	hit := picks{}
	if q != "" {
		for v, n := range t.at {
			if strings.Contains(strings.ToLower(n.path), q) {
				hit[v] = true
				for _, o := range t.outer(v) {
					hit[o] = true
				}
			}
		}
	}
	deep := len(t.kids) > 1
	var out []treeRow
	var walk func(up string, depth int)
	walk = func(up string, depth int) {
		for _, v := range t.kids[up] {
			if q != "" && !hit[v] {
				continue
			}
			n := t.at[v]
			out = append(out, treeRow{value: v, label: n.label, path: n.path, depth: depth, kids: q == "" && len(t.kids[v]) > 0, deep: deep})
			if q != "" || open[v] {
				walk(v, depth+1)
			}
		}
	}
	walk(treeTop, 0)
	return out
}

func searchWords(q *ui.Signal[string]) string {
	return strings.ToLower(strings.TrimSpace(q.Get()))
}

// treeView は候補を階層のまま並べた一覧。kids は子の呼び名。続けて選べる一覧は mark で行に印を付け、1 つだけ選ぶ一覧は one で選んでいる候補を返す。
type treeView struct {
	rows *ui.Memo[[]treeRow]
	open *openRows
	kids string
	mark func(v string) checked
	one  func() string
	note func(v string) string
	pick func(v string)
}

func treeRows(tree *ui.Memo[pickTree], open *openRows, query *ui.Signal[string]) *ui.Memo[[]treeRow] {
	return ui.NewMemoFunc(func() []treeRow { return tree.Get().rows(open.now.Get(), searchWords(query)) }, slices.Equal)
}

// treeIn は開いた行の出方。前からある行は一覧の MoveAnimation で動く。
var treeIn = s.Of(ui.Animate(&ui.Transition{Animation: springLift, Colors: true, Opacity: true, Pose: true}), s.Enter(s.Opacity(0)))

// list は一覧。行の右には、スクロールバーの場所として room を空ける。
func (v treeView) list(room float32) *ui.ListElement[treeRow, string] {
	return ui.List(v.rows.Get, func(r treeRow) string { return r.value }, func(r treeRow, _ ui.ListRow) {
		state := func() checked {
			if v.one == nil {
				return v.mark(r.value)
			}
			if v.one() == r.value {
				return checkOn
			}
			return checkNone
		}
		left := float32(8)
		if r.deep {
			left = float32(6 + r.depth*14)
		}
		ui.Row().Style(pickRow, treeIn, s.Padding(0, 8, 0, left), s.When(func() bool { return v.one != nil && state() == checkOn }, sideRowOn)).Label(r.path).
			Checked(func() bool { return state() == checkOn }).OnClick(func() { v.pick(r.value) }).Children(func() {
			switch {
			case r.kids:
				twist(func() bool { return v.open.has(r.value) }, v.kids, func() { v.open.toggle(r.value) })
			case r.deep:
				noTwist()
			}
			if v.one == nil {
				checkMark(state)
			}
			ui.Text(r.label).Style(s.Grow(1), s.MinWidth(0), oneLine)
			ui.Text(func() string { return v.note(r.value) }).Style(sideCount)
		})
	}).RowHeight(hSideRow).RowStyle(s.Padding(0, room, 0, 0)).MoveAnimation(springSoft)
}
