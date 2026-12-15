package main

import (
	"cmp"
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

func (a *App) toggleFacet(x facet, value string) {
	f := a.filter.Peek()
	v := slices.Clone(f.values(x))
	if i := slices.Index(v, value); i >= 0 {
		v = slices.Delete(v, i, i+1)
	} else {
		v = append(v, value)
	}
	a.filter.Set(f.with(x, v))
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

// facetOption は段の候補。parent はフォルダの親の道筋。
type facetOption struct {
	value, parent, label string
	count                int
}

func facetOptionOf(x facet, value string, folders []Folder) facetOption {
	o := facetOption{value: value, label: value}
	switch {
	case x == facetKind && value == "":
		o.label = "拡張子なし"
	case x == facetFolder && value == "":
		o.label = "フォルダなし"
	case x == facetFolder:
		o.label = "削除したフォルダ"
		for _, f := range folders {
			if f.ID == value {
				o.parent, o.label = parentPath(f), f.Name
			}
		}
	}
	return o
}

// parentPath は親の名前の道筋に区切りを添えたもの。ライブラリの直下なら空。
func parentPath(f Folder) string {
	if n := len(f.Path); n > 1 {
		return strings.Join(f.Path[:n-1], " › ") + " › "
	}
	return ""
}

// facetOptions は ids の項目にある x の段の値を、当てはまる数の多い順に並べる。選んでいる値は 0 件でも出す。
func (l *Lib) facetOptions(x facet, ids, chosen []string) []facetOption {
	counts := map[string]int{}
	for _, v := range chosen {
		counts[v] = 0
	}
	parents := map[string]string{}
	for _, f := range l.folders {
		if f.Parent != "" {
			parents[f.ID] = f.Parent
		}
	}
	for _, id := range ids {
		it := l.items[id]
		if it == nil {
			continue
		}
		d := it.Data.Peek()
		switch x {
		case facetKind:
			counts[kindLabel(d)]++
		case facetTag:
			for _, t := range tagPaths(d.Tags) {
				counts[t]++
			}
		case facetFolder:
			counts[d.Folder]++
			for f := parents[d.Folder]; f != ""; f = parents[f] {
				counts[f]++
			}
		}
	}
	out := make([]facetOption, 0, len(counts))
	for v, n := range counts {
		o := facetOptionOf(x, v, l.Folders.Peek())
		o.count = n
		out = append(out, o)
	}
	slices.SortFunc(out, func(p, q facetOption) int {
		return cmp.Or(cmp.Compare(q.count, p.count), cmp.Compare(p.parent+p.label, q.parent+q.label))
	})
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
		for i := range names {
			names[i] = facetOptionOf(x, v[i], l.Folders.Get()).label
		}
		text := strings.Join(names, "・")
		if len(v) > len(names) {
			text += " ほか " + numberText(len(v)-len(names)) + " 件"
		}
		return text
	}
	chip := ui.Row().Style(facetChip, s.When(on, facetChipOn)).Label(label).OnClick(func() { open.Set(!open.Peek()) })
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
		panel.Label(label).Style(s.Width(240), s.Padding(6), s.Gap(4), popupIn(ui.SideBottom))
		a.facetPanel(x)
	})
}

// facetPanel は x の段の候補。いくつも続けて選べる。候補と件数は、見る所・検索の語と、ほかの段の条件をかけた中で数える。
func (a *App) facetPanel(x facet) {
	opts := ui.NewSignalFunc[[]facetOption](nil, slices.Equal)
	ready := ui.NewSignal(false)
	load := func(k listKey) {
		go func() {
			ids, _, err := a.matched(k)
			a.post(func() {
				if l := a.curLib(); err == nil && l != nil && l.ID == k.where.Lib {
					opts.Set(l.facetOptions(x, ids, a.filter.Peek().values(x)))
					ready.Set(true)
				}
			})
		}()
	}
	key := func() listKey {
		k := a.listKey()
		k.filter = k.filter.with(x, nil)
		return k
	}
	load(key())
	ui.Watch(func() int {
		if l := a.curLib(); l != nil {
			return l.Changed.Get()
		}
		return 0
	}, func(_, _ int) { load(key()) })

	query := ui.NewSignal("")
	if x != facetKind {
		name := facets[x].label + "を検索"
		ui.SearchField(query).Placeholder(name).Label(name).Style(s.Height(hControl), s.FontSize(fsControl), s.NoShrink(true)).Focus()
	}
	rows := ui.NewMemoFunc(func() []facetOption {
		q := strings.ToLower(strings.TrimSpace(query.Get()))
		if q == "" {
			return opts.Get()
		}
		return slices.DeleteFunc(slices.Clone(opts.Get()), func(o facetOption) bool { return !strings.Contains(strings.ToLower(o.parent+o.label), q) })
	}, slices.Equal)
	ui.Show(func() bool { return ready.Get() && len(rows.Get()) == 0 }, func() {
		ui.Text("候補がありません").Style(s.FontSize(fsMeta), s.TextColor(cMuted), s.Padding(6, 8))
	})
	ui.List(rows.Get, func(o facetOption) string { return o.value }, func(o facetOption, _ ui.ListRow) {
		on := func() bool { return slices.Contains(a.filter.Get().values(x), o.value) }
		ui.Row().Style(pickRow).Label(o.parent + o.label).Checked(on).OnClick(func() { a.toggleFacet(x, o.value) }).Children(func() {
			checkMark(func() *ui.SVG {
				if on() {
					return icCheck
				}
				return nil
			})
			ui.Row().Style(rowC, s.Gap(4), s.Grow(1), s.MinWidth(0)).Children(func() {
				if o.parent != "" {
					ui.Text(o.parent).Style(s.TextColor(cMuted), s.MinWidth(0), s.Shrink(1), oneLine)
				}
				ui.Text(o.label).Style(s.MinWidth(0), s.Shrink(1), oneLine)
			})
			ui.Text(numberText(o.count)).Style(sideCount)
		})
	}).RowHeight(hSideRow).RowStyle(s.Padding(0, wScrollbar, 0, 0)).Style(s.Dynamic(func() s.Attr {
		return s.Height(float32(min(len(rows.Get())*hSideRow, 272)))
	}))
}
