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

// facets はフィルタの段。field はコアの条件の段の名前。
var facets = [facetCount]struct{ field, label string }{
	facetKind:   {"kind", "種類"},
	facetTag:    {"tag", "タグ"},
	facetFolder: {"folder", "フォルダ"},
}

// Filter は段ごとに選んだ値。段の中はいずれか、段どうしはすべてに当てはまる項目を出す。書き換えずに作り直し、何も選んでいなければ nil にする。
type Filter [facetCount][]string

func (f *Filter) values(x facet) []string {
	if f == nil {
		return nil
	}
	return f[x]
}

// with は x の段を values に差し替えたフィルタを作る。
func (f *Filter) with(x facet, values []string) *Filter {
	next := &Filter{}
	any := false
	for i := range facetCount {
		next[i] = f.values(i)
		if i == x {
			next[i] = values
		}
		any = any || len(next[i]) > 0
	}
	if !any {
		return nil
	}
	return next
}

func (f *Filter) rules() []map[string]any {
	out := []map[string]any{}
	for i := range facetCount {
		if v := f.values(i); len(v) > 0 {
			out = append(out, map[string]any{"field": facets[i].field, "op": "any", "values": v})
		}
	}
	return out
}

func (a *App) clearFilter() { a.filter.Set(nil) }

// toggleFacet は x の段の value を選ぶか外す。コアの条件は内側の値も含むので、選ぶときは外側と内側で選んでいた値を外す。
func (a *App) toggleFacet(x facet, value string) {
	f, l := a.filter.Peek(), a.curLib()
	if l == nil {
		return
	}
	v := slices.Clone(f.values(x))
	if i := slices.Index(v, value); i >= 0 {
		a.filter.Set(f.with(x, slices.Delete(v, i, i+1)))
		return
	}
	folders := byFolderID(l.Folders.Peek())
	outer := facetOuter(x, value, folders)
	v = slices.DeleteFunc(v, func(o string) bool {
		return slices.Contains(outer, o) || slices.Contains(facetOuter(x, o, folders), value)
	})
	a.filter.Set(f.with(x, append(v, value)))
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

// canFilter はフィルタが働く場所か。削除済みと、フォルダやタグを並べるページでは働かない。
func (a *App) canFilter() bool {
	w := a.where.Get()
	l := a.lib(w.Lib)
	return a.phase.Get() == PhaseReady && l != nil && l.Loaded.Get() && !l.Info.Get().Locked && w.Kind != PlaceTrash && !a.indexShown()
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
		n.label = "削除したフォルダ"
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

// facetNodes は ids の項目にある x の段の値を、当てはまる数の多い順に並べる。選んでいる値とその外側は 0 件でも出す。
func (l *Lib) facetNodes(x facet, ids, chosen []string) []treeNode {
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
	out := make([]treeNode, 0, len(counts))
	for v, c := range counts {
		n := facetNode(x, v, folders)
		n.n = c
		out = append(out, n)
	}
	slices.SortFunc(out, func(p, q treeNode) int { return cmp.Or(cmp.Compare(q.n, p.n), cmp.Compare(p.path, q.path)) })
	return out
}

var (
	filterRow = s.Of(rowC, s.Height(42), s.NoShrink(true), s.Gap(6), s.Padding(0, 16), s.BorderWidth(0, 0, 1, 0), s.BorderColor(cLine))
	facetChip = s.Of(rowC, s.Height(28), s.NoShrink(true), s.Gap(4), s.Padding(0, 8), s.Radius(rMd), s.FontSize(fsMeta), oneLine,
		s.BorderWidth(1), s.BorderStyle(s.Dashed), s.BorderColor(cLineStrong), s.TextColor(cInk2), pressFace, popIn)
	facetChipOn = s.Of(s.BorderStyle(s.Solid), s.BorderColor(cTagLine), s.Background(cTagBg), s.TextColor(cTagInk),
		s.Hover(s.Background(cTagBg), s.TextColor(cTagInk)))
)

// filterButton は条件の札の行を出し入れする。条件をかけているあいだは、行をしまってもオンの色にする。
func (a *App) filterButton() {
	ui.Box().Style(iconButton, s.When(func() bool { return a.canFilter() && (a.filterOpen.Get() || a.filter.Get() != nil) }, iconButtonOn)).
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

// filterBar は一覧の上の、条件の札の行。
func (a *App) filterBar() {
	ui.Show(func() bool { return a.filterOpen.Get() && a.canFilter() }, func() {
		ui.Box().Style(foldIn, s.NoShrink(true)).Children(func() {
			ui.Row().Style(filterRow, a.paneRow()).Label("フィルタ").Children(func() {
				for x := range facetCount {
					a.facetChip(x)
				}
				ui.Spacer()
				ui.Show(func() bool { return a.filter.Get() != nil }, func() {
					ui.Row().Style(rowC, s.Height(28), s.Padding(0, 8), s.Radius(rMd), s.NoShrink(true), s.FontSize(fsMeta), s.TextColor(cInk2), pressFace, popIn).
						Label("フィルタを解除").OnClick(a.clearFilter).Children(func() { ui.Text("解除") })
				})
			})
		})
	})
}

func (a *App) facetChip(x facet) {
	label := facets[x].label
	open := ui.NewSignal(false)
	on := func() bool { return len(a.filter.Get().values(x)) > 0 }
	chosen := func() string {
		l := a.curLib()
		v := a.filter.Get().values(x)
		if l == nil || len(v) == 0 {
			return ""
		}
		names := make([]string, min(len(v), 3))
		folders := byFolderID(l.Folders.Get())
		for i := range names {
			n := facetNode(x, v[i], folders)
			names[i] = n.label
			if x == facetTag {
				names[i] = n.path
			}
		}
		text := strings.Join(names, "・")
		if len(v) > len(names) {
			text += " ほか " + numberText(len(v)-len(names)) + " 件"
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
	chip := ui.Row().Style(facetChip, s.When(on, facetChipOn)).Label(label).OnClick(toggle)
	chip.Children(func() {
		ui.Show(func() bool { return !on() }, func() { ui.Icon(icPlus).Style(s.FontSize(11)) })
		ui.Text(label)
		ui.Show(on, func() {
			ui.Text(chosen).Style(s.FontWeight(s.Bold), s.TextColor(cInk), s.MaxWidth(240), oneLine)
		})
		ui.Icon(icChevD).Style(s.FontSize(11))
		ui.Show(on, func() {
			ui.Box().Style(chipX, s.Margin(0, -4, 0, 0)).Label(label + "の条件を外す").OnClick(func() { a.filter.Set(a.filter.Peek().with(x, nil)) }).
				Children(func() { ui.Icon(icClose).Style(s.FontSize(10)) })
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

// facetLoad は x の段の候補を求めて done に渡す。見る所・検索の語と、ほかの段の条件をかけた中で数える。
func (a *App) facetLoad(x facet, done func([]treeNode)) {
	k := a.listKey()
	l := a.lib(k.where.Lib)
	if l == nil {
		return
	}
	// x の条件をかけていなければ、数える項目は今の一覧と同じ
	if len(k.filter.values(x)) == 0 && a.listed == k {
		items := a.order.Peek()
		ids := make([]string, len(items))
		for i, it := range items {
			ids[i] = it.ID
		}
		done(l.facetNodes(x, ids, nil))
		return
	}
	k.filter = k.filter.with(x, nil)
	go func() {
		ids, _, err := a.matched(k)
		a.post(func() {
			switch {
			case a.where.Peek() != k.where || a.lib(k.where.Lib) != l:
			case err == nil:
				done(l.facetNodes(x, ids, a.filter.Peek().values(x)))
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
	chosen := func() []string { return a.filter.Get().values(x) }
	var open []string
	for _, v := range a.filter.Peek().values(x) {
		open = append(open, facetOuter(x, v, byFolderID(l.Folders.Peek()))...)
	}
	ui.Watch(l.Changed.Get, func(_, _ int) { a.facetLoad(x, opts.Set) })

	query := ui.NewSignal("")
	if x != facetKind {
		name := facets[x].label + "を検索"
		ui.SearchField(query).Placeholder(name).Label(name).Style(s.Height(hControl), s.FontSize(fsControl), s.NoShrink(true)).Focus()
	}
	tree := ui.NewMemoFunc(func() pickTree { return newPickTree(opts.Get()) }, nil)
	v := treeView{open: a.openRows("filter/"+facets[x].field+"/"+l.ID, open), kids: kidTags}
	if x == facetFolder {
		v.kids = kidFolders
	}
	v.rows = treeRows(tree, v.open, query)
	v.note = func(v string) string { return numberText(tree.Get().at[v].n) }
	v.pick = func(v string) { a.toggleFacet(x, v) }
	v.mark = func(v string) checked {
		t, on := tree.Get(), chosen()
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
