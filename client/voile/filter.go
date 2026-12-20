package main

import (
	"cmp"
	"errors"
	"slices"
	"strings"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/4OF-fof/patchouli/sdk/go/core"
)

type facet int

const (
	facetKind facet = iota
	facetTag
	facetFolder
	facetCount
)

// facets はフィルタの段。値はコアの条件の段の名前。
var facets = [facetCount]string{facetKind: fieldKind, facetTag: fieldTag, facetFolder: fieldFolder}

func (x facet) label() string { return fieldLabel(facets[x]) }

func facetOf(field string) (facet, bool) {
	i := slices.Index(facets[:], field)
	return facet(i), i >= 0
}

// Filter は札で選んだ条件。段の中はいずれか（タグは既定ですべて）、段どうしはすべてに当てはまる項目を出す。書き換えずに作り直し、何も選んでいなければ nil にする。
type Filter struct {
	sets [facetCount][]string
	// anyTags は選んだタグのいずれかが付いた項目を出すか。既定はすべてが付いた項目だけを出す
	anyTags bool
	// dup は内容が同じ項目がほかにあるものだけを出すか
	dup bool
}

func (f *Filter) values(x facet) []string {
	if f == nil {
		return nil
	}
	return f.sets[x]
}

func (f *Filter) everyTag() bool { return f != nil && len(f.sets[facetTag]) > 0 && !f.anyTags }

func (f *Filter) dups() bool { return f != nil && f.dup }

// edit は f を写して change を当てたフィルタを作る。
func (f *Filter) edit(change func(n *Filter)) *Filter {
	n := &Filter{}
	if f != nil {
		*n = *f
	}
	change(n)
	return n.orNil()
}

func (f *Filter) orNil() *Filter {
	if len(f.sets[facetTag]) == 0 {
		f.anyTags = false
	}
	if !f.dup && !slices.ContainsFunc(f.sets[:], func(v []string) bool { return len(v) > 0 }) {
		return nil
	}
	return f
}

// with は x の段を values に差し替えたフィルタを作る。
func (f *Filter) with(x facet, values []string) *Filter {
	return f.edit(func(n *Filter) { n.sets[x] = values })
}

// take は条件の 1 行を札の条件として受け取る。札で表せないか、その段をもう受け取っていれば false を返す。
func (f *Filter) take(r Rule) bool {
	if r.group() || r.Op == opNone {
		return false
	}
	if r.Field == fieldState && !f.dup && slices.Equal(r.Values, []string{stateDup}) {
		f.dup = true
		return true
	}
	x, ok := facetOf(r.Field)
	if !ok || len(f.sets[x]) > 0 || r.Op == opAll && x != facetTag {
		return false
	}
	f.sets[x] = r.Values
	if x == facetTag {
		f.anyTags = r.Op == opAny && len(r.Values) > 1
	}
	return true
}

func (f *Filter) rules() []Rule {
	out := []Rule{}
	for x := range facetCount {
		if v := f.values(x); len(v) > 0 {
			op := opAny
			if x == facetTag && len(v) > 1 && f.everyTag() {
				op = opAll
			}
			out = append(out, Rule{Field: facets[x], Op: op, Values: v})
		}
	}
	if f.dups() {
		out = append(out, Rule{Field: fieldState, Op: opAny, Values: []string{stateDup}})
	}
	return out
}

// equal は同じ項目を出す条件か。値の並びの違いは見ない。
func (f *Filter) equal(o *Filter) bool {
	for x := range facetCount {
		if !f.equalAt(o, x) {
			return false
		}
	}
	return f.dups() == o.dups()
}

func (f *Filter) equalAt(o *Filter, x facet) bool {
	v := f.values(x)
	return sameValues(v, o.values(x)) && (x != facetTag || len(v) < 2 || f.everyTag() == o.everyTag())
}

// filterNow は札に出す条件。スマートフォルダを見ていれば、その条件のうち札で表せる分。
func (a *App) filterNow() *Filter {
	if c := a.condNow(); c != nil {
		return c.parts().filter
	}
	return a.filter.Get()
}

// setFilter は札の条件を変える。スマートフォルダを見ていれば、その条件を変える。保存を押すまで書き換えない。
func (a *App) setFilter(f *Filter) {
	if c := ui.Untrack(a.condNow); c != nil {
		a.setDraft(c.with(f))
		return
	}
	a.filter.Set(f)
}

func (a *App) clearFilter() { a.filter.Set(nil) }

// toggleFacet は x の段の value を選ぶか外す。
func (a *App) toggleFacet(x facet, value string) {
	l := a.lib(a.where.Peek().Lib)
	if l == nil {
		return
	}
	f := ui.Untrack(a.filterNow)
	a.setFilter(f.with(x, toggled(facets[x], f.values(x), value, byFolderID(l.Folders.Peek()))))
}

// facetsFixed は条件グループを含むスマートフォルダを見ていて、フィルタの行の外から札を変えられないか。変えられなければ知らせる。
func (a *App) facetsFixed() bool {
	if sm := ui.Untrack(a.condNow); sm != nil && sm.parts().fixed {
		a.ctx.ToastAction("条件グループを含むため、フィルタを追加できません", "条件を編集", a.editSmartHere)
		return true
	}
	return false
}

// filterTag はタグの札に tag を足し、もう入れていれば外す。ビューアは閉じ、タグやファイルのない情報を並べるページでは「すべて」へ移る。
func (a *App) filterTag(tag string) {
	if a.facetsFixed() {
		return
	}
	a.closeViewer()
	if w := a.where.Peek(); w.Kind.isIndex() {
		a.choose(Where{Lib: w.Lib, Kind: PlaceAll})
	}
	a.toggleFacet(facetTag, tag)
	a.filterOpen.Set(true)
}

// toggled は values に value を足すか外したもの。コアの条件は内側の値も含むので、足すときは外側と内側で選んでいた値を外す。
func toggled(field string, values []string, value string, folders map[string]Folder) []string {
	v := slices.Clone(values)
	if i := slices.Index(v, value); i >= 0 {
		return slices.Delete(v, i, i+1)
	}
	if x, ok := facetOf(field); ok {
		outer := facetOuter(x, value, folders)
		v = slices.DeleteFunc(v, func(o string) bool {
			return slices.Contains(outer, o) || slices.Contains(facetOuter(x, o, folders), value)
		})
	}
	return append(v, value)
}

// facetUp は x の段の値の外側の値。いちばん外側なら treeTop。
func facetUp(x facet, value string, folders map[string]Folder) string {
	switch x {
	case facetTag:
		if up, _ := splitTag(value); up != "" {
			return up
		}
	case facetFolder:
		if up := folders[value].Parent; up != "" {
			return up
		}
	}
	return treeTop
}

// facetOuter は x の段の値の外側の値を、内側から順に返す。
func facetOuter(x facet, value string, folders map[string]Folder) []string {
	var out []string
	for up := facetUp(x, value, folders); up != treeTop; up = facetUp(x, up, folders) {
		out = append(out, up)
	}
	return out
}

// ready は見ているライブラリの中身を読み終えているか。
func (a *App) ready() bool {
	l := a.lib(a.where.Get().Lib)
	return a.phase.Get() == PhaseReady && l != nil && l.Loaded.Get() && !l.Info.Get().Locked
}

// canFilter はフィルタが働く場所か。削除済みと、タグやファイルのない情報を並べるページでは働かない。
func (a *App) canFilter() bool {
	return a.ready() && a.where.Get().Kind != PlaceTrash && !a.indexShown()
}

// kindLabel はコアの条件の種類の値。
func kindLabel(d core.Item) string {
	if d.Note {
		return "ノート"
	}
	return strings.ToUpper(d.Ext)
}

func facetNode(x facet, value string, folders map[string]Folder) treeNode {
	n := treeNode{value: value, up: facetUp(x, value, folders), label: value}
	switch {
	case x == facetKind && value == "":
		n.label = "拡張子なし"
	case x == facetTag:
		_, n.label = splitTag(value)
		n.path = value
	case x == facetFolder && value == "":
		n.label = "フォルダなし"
	case x == facetFolder:
		n.label = "削除済みのフォルダ"
		if f, ok := folders[value]; ok {
			n.label = f.Name
			n.path = parentPath(f) + f.Name
		}
	}
	if n.path == "" {
		n.path = n.label
	}
	return n
}

// parentPath は親の名前の道筋に区切りを添えたもの。ライブラリの直下なら空。
func parentPath(f Folder) string {
	if n := len(f.Path); n > 1 {
		return strings.Join(f.Path[:n-1], " › ") + " › "
	}
	return ""
}

// facetHere は w で x の段の今いる場所の値。なければ空。
func facetHere(x facet, w Where) string {
	if x == facetFolder && w.Kind == PlaceFolder || x == facetTag && w.Kind == PlaceTag {
		return w.ID
	}
	return ""
}

// facetNodes は ids の項目にある x の段の値を、当てはまる数の多い順に並べる。選んでいる値とその外側は 0 件でも出す。
// here は今いる場所の値。それと外側はすべての項目に当てはまるので、選んでいなければ出さずに、すぐ内側の値をいちばん外側にする。
// 外側の値のほかの内側の値もいちばん外側に出し、どこの内側かわかるよう道筋で書く。
func (l *Lib) facetNodes(x facet, ids, chosen []string, here string) []treeNode {
	items := func(yield func(*Item) bool) {
		for _, id := range ids {
			if it := l.items[id]; it != nil && !yield(it) {
				return
			}
		}
	}
	counts := map[string]int{}
	switch x {
	case facetKind:
		for it := range items {
			counts[kindLabel(it.Data.Peek())]++
		}
	case facetTag:
		for it := range items {
			for _, t := range tagPaths(it.Data.Peek().Tags) {
				counts[t]++
			}
		}
	case facetFolder:
		counts = l.folderCounts(items)
	}
	folders := byFolderID(l.Folders.Peek())
	for _, v := range chosen {
		for _, v := range append(facetOuter(x, v, folders), v) {
			counts[v] += 0
		}
	}
	var above []string
	if here != "" {
		above = append(facetOuter(x, here, folders), here)
		if slices.ContainsFunc(chosen, func(v string) bool { return slices.Contains(above, v) }) {
			above, here = nil, ""
		}
	}
	out := make([]treeNode, 0, len(counts))
	for v, c := range counts {
		if slices.Contains(above, v) {
			continue
		}
		n := facetNode(x, v, folders)
		if slices.Contains(above, n.up) {
			if n.up != here {
				n.label = n.path
			}
			n.up = treeTop
		}
		n.n = c
		out = append(out, n)
	}
	sortNodes(out)
	return out
}

func sortNodes(nodes []treeNode) {
	slices.SortFunc(nodes, func(p, q treeNode) int { return cmp.Or(cmp.Compare(q.n, p.n), cmp.Compare(p.path, q.path)) })
}

var (
	filterRow = s.Of(rowC, s.Height(42), s.NoShrink(true), s.Gap(6), s.Padding(0, 16), s.BorderWidth(0, 0, 1, 0), s.BorderColor(cLine))
	facetChip = s.Of(rowC, s.Height(28), s.NoShrink(true), s.Gap(4), s.Padding(0, 8), s.Radius(rMd), s.FontSize(fsMeta), oneLine,
		s.BorderWidth(1), s.BorderStyle(s.Dashed), s.BorderColor(cLineStrong), s.TextColor(cInk2), pressFace, popIn)
	facetChipOn = s.Of(s.BorderStyle(s.Solid), s.BorderColor(cTagLine), s.Background(cTagBg), s.TextColor(cTagInk),
		s.Hover(s.Background(cTagBg), s.TextColor(cTagInk)))
	// facetChipDraft は保存していない札
	facetChipDraft = s.Of(s.BorderStyle(s.Dashed), s.BorderColor(cAccentInk))
	facetValue     = s.Of(s.FontWeight(s.Bold), s.TextColor(cInk), s.MaxWidth(240), oneLine)
	filterText     = s.Of(rowC, s.Height(28), s.Padding(0, 8), s.Radius(rMd), s.NoShrink(true), s.FontSize(fsMeta), s.TextColor(cInk2), pressFace)
)

// filterButton は条件の札の行を出し入れする。条件をかけているあいだは、行をしまってもオンの色にする。
func (a *App) filterButton() {
	ui.Box().Style(iconButton, s.When(func() bool {
		return a.canFilter() && (a.filterOpen.Get() || a.condNow() != nil || a.filter.Get() != nil)
	}, iconButtonOn)).
		Tooltip(func() string {
			if a.filterOpen.Get() {
				return "フィルタを隠す"
			}
			return "フィルタを表示"
		}).
		Disabled(func() bool { return !a.canFilter() }).
		OnClick(func() { a.filterOpen.Set(!a.filterOpen.Peek()) }).
		Children(func() { ui.Icon(icFilter).Style(s.FontSize(16)) })
}

// filterBar は一覧の上の、条件の札の行。スマートフォルダの条件を変えて保存していないあいだは、しまっていても出す。
func (a *App) filterBar() {
	ui.Show(func() bool { return (a.filterOpen.Get() || a.draft.Get() != nil) && a.canFilter() }, func() {
		ui.Box().Style(foldIn, s.NoShrink(true)).Children(func() {
			ui.Row().Style(filterRow, a.paneRow()).Label("フィルタ").Children(func() {
				ui.Row().Style(rowC, s.Gap(6), s.Grow(1), s.Basis(0), s.MinWidth(0), s.Overflow(s.Clip)).Children(func() {
					ui.Show(func() bool { c := a.condNow(); return c == nil || !c.parts().fixed }, func() {
						for x := range facetCount {
							a.facetChip(x)
						}
						a.dupChip()
					})
					a.restChips()
				})
				ui.Show(func() bool { return a.condNow() == nil && a.filter.Get() != nil }, func() {
					ui.Row().Style(filterText, popIn).Label("フィルタを解除").OnClick(a.clearFilter).Children(func() { ui.Text("解除") })
				})
				ui.Show(func() bool { return a.draft.Get() != nil }, func() {
					ui.Row().Style(filterText, popIn).Label("条件の変更を元に戻す").OnClick(func() { a.draft.Set(nil) }).Children(func() { ui.Text("元に戻す") })
					ui.PrimaryButton("保存").Label("条件の変更を保存").OnClick(a.saveDraft).
						Disabled(func() bool { d := a.draft.Get(); return d != nil && !d.narrows() }).Style(s.Height(28), s.FontSize(fsMeta), s.NoShrink(true), popIn)
				})
			})
		})
	})
}

// drafted は見ているスマートフォルダの札の条件が、保存したものから変わっているか。same は札ごとの比べ方。
func (a *App) drafted(same func(now, was *Filter) bool) func() bool {
	return func() bool {
		sm := a.smartNow()
		return sm != nil && a.draft.Get() != nil && !same(a.filterNow(), sm.Cond.parts().filter)
	}
}

func (a *App) chipClose(label string, fn func()) {
	ui.Box().Style(chipX, s.Margin(0, -4, 0, 0)).Label(label).OnClick(fn).
		Children(func() { ui.Icon(icClose).Style(s.FontSize(10)) })
}

func (a *App) facetChip(x facet) {
	label := x.label()
	open := ui.NewSignal(false)
	on := func() bool { return len(a.filterNow().values(x)) > 0 }
	chosen := func() string {
		l := a.curLib()
		f := a.filterNow()
		v := f.values(x)
		if l == nil || len(v) == 0 {
			return ""
		}
		names := make([]string, min(len(v), 3))
		folders := byFolderID(l.Folders.Get())
		for i := range names {
			names[i] = valueLabel(facets[x], v[i], folders)
		}
		text := strings.Join(names, "・")
		if len(v) > len(names) {
			text += " ほか " + numberText(len(v)-len(names)) + " 件"
		}
		if x == facetTag && len(v) > 1 && !f.everyTag() {
			text += "（いずれか）"
		}
		return text
	}
	opts := ui.NewSignalFunc[[]treeNode](nil, slices.Equal)
	// 候補がそろってから開く。先に開くと検索欄だけが出て、一覧があとから伸びる
	asked := 0
	toggle := func() {
		asked++
		if open.Peek() {
			open.Set(false)
			return
		}
		n := asked
		a.facetLoad(x, func(nodes []treeNode) {
			if n == asked {
				opts.Set(nodes)
				open.Set(true)
			}
		})
	}
	draft := a.drafted(func(now, was *Filter) bool { return now.equalAt(was, x) })
	chip := ui.Row().Style(facetChip, s.When(on, facetChipOn), s.When(draft, facetChipDraft)).Label(label).OnClick(toggle)
	chip.Children(func() {
		ui.Show(func() bool { return !on() }, func() { ui.Icon(icPlus).Style(s.FontSize(11)) })
		ui.Text(label)
		ui.Show(on, func() { ui.Text(chosen).Style(facetValue) })
		ui.Icon(icChevD).Style(s.FontSize(11))
		ui.Show(on, func() {
			a.chipClose(label+"の条件を解除", func() { a.setFilter(ui.Untrack(a.filterNow).with(x, nil)) })
		})
	})
	ui.Popover(chip, open, func(panel ui.Element) {
		w := float32(280)
		if x == facetKind {
			w = 240
		}
		panel.Label(label).Style(s.Width(w), s.Padding(padPanel), s.Gap(6), popupIn(ui.SideBottom))
		a.facetPanel(x, opts)
	})
}

func (a *App) dupChip() {
	on := func() bool { return a.filterNow().dups() }
	toggle := func() { a.setFilter(ui.Untrack(a.filterNow).edit(func(n *Filter) { n.dup = !n.dup })) }
	draft := a.drafted(func(now, was *Filter) bool { return now.dups() == was.dups() })
	ui.Row().Style(facetChip, s.When(on, facetChipOn), s.When(draft, facetChipDraft)).Label("重複あり").Checked(on).
		Tooltip("同じ内容のファイルが重複している項目を表示").OnClick(toggle).Children(func() {
		ui.Show(func() bool { return !on() }, func() { ui.Icon(icPlus).Style(s.FontSize(11)) })
		ui.Text("重複あり")
		ui.Show(on, func() { a.chipClose("重複ありの条件を解除", toggle) })
	})
}

type restChip struct {
	// at は条件の行の番号
	at   int
	text string
	// whole は条件の全体を 1 つにまとめた札か。解除のボタンは付けない
	whole bool
}

// restChips は見ているスマートフォルダの条件のうち、フィルタの札で表せない行。押すと条件のダイアログを開く。
func (a *App) restChips() {
	chips := func() []restChip {
		c, l := a.condNow(), a.curLib()
		if c == nil || l == nil {
			return nil
		}
		var out []restChip
		folders := byFolderID(l.Folders.Get())
		p := c.parts()
		for i, r := range p.rest {
			out = append(out, restChip{at: i, text: ruleText(r, folders), whole: p.fixed})
		}
		return out
	}
	ui.For(chips, func(r restChip) restChip { return r }, func(r restChip) {
		ui.Row().Style(facetChip, facetChipOn).Label(r.text).Tooltip(r.text).OnClick(a.editSmartHere).Children(func() {
			if r.whole {
				ui.Text(r.text).Style(facetValue, s.MaxWidth(560))
				return
			}
			ui.Text(r.text).Style(facetValue)
			a.chipClose("「"+r.text+"」を解除", func() {
				if c := ui.Untrack(a.condNow); c != nil && r.at < len(c.parts().rest) {
					a.setDraft(c.without(r.at))
				}
			})
		})
	})
}

// facetLoad は x の段の候補を求めて done に渡す。見る所・検索の語と、ほかの段の条件をかけた中で数える。
func (a *App) facetLoad(x facet, done func([]treeNode)) {
	k := a.listKey()
	// フィルタは中のフォルダの項目にもかかるので、格納した一覧からは数えない
	k.nest = false
	l := a.lib(k.where.Lib)
	if l == nil {
		return
	}
	f := ui.Untrack(a.filterNow)
	// x の条件をかけていなければ、数える項目は今の一覧と同じ。すべてを含むタグは選ぶほど減るので、かけたまま数える
	if len(f.values(x)) > 0 && !(x == facetTag && f.everyTag()) {
		if k.cond != nil {
			k.cond = k.cond.with(f.with(x, nil))
		} else {
			k.filter = f.with(x, nil)
		}
	} else if a.listed == k {
		done(l.facetNodes(x, idsOf(a.order.Peek()), f.values(x), facetHere(x, k.where)))
		return
	}
	go func() {
		ids, _, err := a.matched(k)
		a.post(func() {
			switch {
			case a.where.Peek() != k.where || a.lib(k.where.Lib) != l:
			case err == nil:
				done(l.facetNodes(x, ids, ui.Untrack(a.filterNow).values(x), facetHere(x, k.where)))
			case !errors.Is(err, core.ErrLost):
				a.ctx.Toast("候補の取得に失敗しました：" + err.Error())
			}
		})
	}()
}

// facetPanel は x の段の候補 opts の一覧。いくつも続けて選べる。
func (a *App) facetPanel(x facet, opts *ui.Signal[[]treeNode]) {
	l := a.lib(a.where.Peek().Lib)
	if l == nil {
		return
	}
	a.choosing++
	ui.OnCleanup(func() {
		a.choosing--
		a.focusGrid()
	})
	ui.Watch(l.Changed.Get, func(_, _ int) { a.facetLoad(x, opts.Set) })
	if x == facetTag {
		a.everyTagSwitch(opts)
	}
	a.valueList(valueList{
		field: facets[x], key: "filter", lib: l, nodes: opts.Get,
		chosen: func() []string { return a.filterNow().values(x) },
		pick:   func(v string) { a.toggleFacet(x, v) },
	})
}

// everyTagSwitch はタグを 2 つ以上選んだとき、いずれかを含むか、すべてを含むかを選ぶ。
func (a *App) everyTagSwitch(opts *ui.Signal[[]treeNode]) {
	every := func() bool { return a.filterNow().everyTag() }
	ui.WatchFunc(a.filterNow, func(f, prev *Filter) {
		if f.everyTag() || prev.everyTag() {
			a.facetLoad(facetTag, opts.Set)
		}
	}, func(p, q *Filter) bool { return p.everyTag() == q.everyTag() && p.equal(q) })
	ui.Show(func() bool { return len(a.filterNow().values(facetTag)) > 1 }, func() {
		at := func() int {
			if every() {
				return 1
			}
			return 0
		}
		mode := ui.NewSignal(ui.Untrack(at))
		ui.Watch(at, func(i, _ int) { mode.Set(i) })
		ui.Watch(mode.Get, func(i, _ int) {
			if on := i == 1; on != ui.Untrack(every) {
				a.setFilter(ui.Untrack(a.filterNow).edit(func(n *Filter) { n.anyTags = !on }))
			}
		})
		ui.Box().Style(foldIn, s.NoShrink(true)).Children(func() {
			ui.Segmented(mode, opLabel(fieldTag, opAny), opLabel(fieldTag, opAll)).FillEqually().Label("選択したタグの条件")
		})
	})
}

// valueList は条件の段の値を続けて選ぶ一覧。key は一覧の置き場所の名前で、開いている行を段ごと・ライブラリごとに覚えるのに使う。
type valueList struct {
	field, key string
	lib        *Lib
	nodes      func() []treeNode
	chosen     func() []string
	pick       func(v string)
}

func (a *App) valueList(c valueList) {
	x, deep := facetOf(c.field)
	outerOf := func(v string) []string {
		if !deep {
			return nil
		}
		return facetOuter(x, v, byFolderID(c.lib.Folders.Peek()))
	}
	var open []string
	for _, v := range ui.Untrack(c.chosen) {
		open = append(open, outerOf(v)...)
	}
	query := ui.NewSignal("")
	if c.field != fieldKind && fixedValues(c.field) == nil {
		name := fieldLabel(c.field) + "を検索"
		ui.SearchField(query).Placeholder(name).Label(name).Style(s.Height(hControl), s.FontSize(fsControl), s.NoShrink(true)).Focus()
	}
	tree := ui.NewMemoFunc(func() pickTree { return newPickTree(c.nodes()) }, nil)
	v := treeView{open: a.openRows(c.key+"/"+c.field+"/"+c.lib.ID, open), kids: kidTags, pick: c.pick}
	if c.field == fieldFolder {
		v.kids = kidFolders
	}
	v.rows = treeRows(tree, v.open, query)
	v.note = func(v string) string {
		if n := tree.Get().at[v].n; n >= 0 {
			return numberText(n)
		}
		return ""
	}
	v.mark = func(v string) checked {
		t, on := tree.Get(), c.chosen()
		outer := t.outer(v)
		switch {
		case slices.Contains(on, v):
			return checkOn
		case slices.ContainsFunc(on, func(o string) bool { return slices.Contains(t.outer(o), v) }):
			return checkPart
		case slices.ContainsFunc(on, func(o string) bool { return slices.Contains(outer, o) }):
			return checkUnder
		}
		return checkNone
	}
	ui.Show(func() bool { return len(v.rows.Get()) == 0 }, func() {
		ui.Text("候補がありません").Style(s.FontSize(fsMeta), s.TextColor(cMuted), s.Padding(6, 8))
	})
	v.list(padPanel).Style(s.Margin(0, -padPanel, 0, 0), ui.Animate(&ui.Transition{Animation: springSoft, Height: true}), s.Dynamic(func() s.Attr {
		return s.Height(float32(min(len(v.rows.Get())*hSideRow, 272)))
	}))
}
