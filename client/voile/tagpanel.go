package main

import (
	"cmp"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

const (
	wTagPanel = 520
	hTagPanel = 350
	// tagRoomLeast は下に出すのに要る高さ。これだけ空いていれば、上のほうが広くても縮めて下に出す
	tagRoomLeast = 200
	wTagSide     = 216
	// panelPartTags は、一部の項目だけに付いたタグを札で並べる数。超えた分は右の一覧で見る
	panelPartTags = 24
	// suggestMost は推奨タグを尋ねる項目の数。コアは 1 件ずつ求めるので、多く選んだときは先頭だけにする
	suggestMost = 50
	// recentKept は最近使用したタグをライブラリごとに覚える数、recentShown は出す数
	recentKept  = 24
	recentShown = 6
)

var (
	tagHead  = s.Of(rowC, s.Height(24), s.NoShrink(true), s.Gap(4), s.FontSize(fsTiny), s.FontWeight(s.Bold), s.TextColor(cMuted))
	tagBlock = s.Of(foldIn, s.Gap(2), s.Padding(0, 0, 10))
	tagLink  = s.Of(s.Height(20), s.Padding(0, 4), s.Radius(rSm), s.NoShrink(true), center, s.FontWeight(s.Medium), s.TextColor(cAccentInk), pressFace)
	chipNote = s.Of(s.FontSize(fsTiny), s.TextColor(cMuted))
)

// ownTag は付いているタグの札。× で items のすべてから外す。filter があれば、押すとそのタグで一覧を絞る。
func (a *App) ownTag(items func() []*Item, tag string, filter func(tag string)) {
	chip := ui.Row().Style(tagChip, popIn, s.Gap(2), s.Padding(0, 4, 0, 8), s.MaxWidth(s.Percent(100)))
	if filter != nil {
		chip.Style(s.Cursor(s.CursorPointer)).
			Tooltip(func() string {
				if slices.Contains(a.filterNow().values(facetTag), tag) {
					return "クリックでフィルタから外す"
				}
				return "クリックでフィルタに追加"
			}).
			OnClick(func() { filter(tag) })
	}
	chip.Children(func() {
		ui.Text(tag).Style(s.MinWidth(0), s.Shrink(1), oneLine)
		ui.Box().Style(chipX).Label("「" + tag + "」を削除").OnClick(func() { a.setTag(items(), tag, false) }).
			Children(func() { ui.Icon(icClose).Style(s.FontSize(10)) })
	})
}

// partTag は一部の項目だけに付いたタグの札。押すと items のすべてに付ける。n は付いている数。
func (a *App) partTag(items func() []*Item, tag string, n func() int) {
	ui.Row().Style(suggestChip, s.BorderStyle(s.Solid), s.BorderColor(cLineStrong), s.MaxWidth(s.Percent(100))).
		Tooltip(func() string { return fmt.Sprintf("クリックで %s 件すべてに追加", countText(len(items()))) }).
		OnClick(func() { a.setTag(items(), tag, true) }).Children(func() {
		ui.Text(tag).Style(s.MinWidth(0), s.Shrink(1), oneLine)
		ui.Text(func() string { return shareText(n(), len(items())) }).Style(chipNote)
	})
}

// newTag はまだ付いていないタグの札。押すと items のすべてに付ける。
func (a *App) newTag(items func() []*Item, tag, note string) {
	ui.Row().Style(suggestChip, s.MaxWidth(s.Percent(100))).Tooltip("クリックでタグを追加").
		OnClick(func() { a.setTag(items(), tag, true) }).Children(func() {
		ui.Icon(icPlus).Style(s.FontSize(11), s.NoShrink(true))
		ui.Text(tag).Style(s.MinWidth(0), s.Shrink(1), oneLine)
		if note != "" {
			ui.Text(note).Style(chipNote)
		}
	})
}

// tagMarks は items に付いているタグ list の札。すべてに付いたものを先に並べ、一部だけのものは most 個まで並べる。返すのは並べきれない数。
// filter はすべてに付いたタグの札を押したときに、そのタグで一覧を絞る。nil なら押せない。
func (a *App) tagMarks(items func() []*Item, list *ui.Memo[[]tally], most int, filter func(tag string)) (rest func() int) {
	split := func() (all, part []string) {
		for _, t := range list.Get() {
			if t.n >= len(items()) {
				all = append(all, t.name)
			} else {
				part = append(part, t.name)
			}
		}
		return all, part
	}
	name := func(t string) string { return t }
	ui.For(func() []string { all, _ := split(); return all }, name, func(t string) { a.ownTag(items, t, filter) })
	ui.For(func() []string { _, part := split(); return part[:min(len(part), most)] }, name, func(t string) {
		a.partTag(items, t, func() int {
			if i := slices.IndexFunc(list.Get(), func(x tally) bool { return x.name == t }); i >= 0 {
				return list.Get()[i].n
			}
			return 0
		})
	})
	return func() int { _, part := split(); return max(0, len(part)-most) }
}

func shareText(n, all int) string {
	if n <= 0 {
		return ""
	}
	return countText(n) + " / " + countText(all)
}

// suggested は items の推奨タグと、それを推奨された項目の数。どれかの項目に付いているタグは外す。
func (a *App) suggested(items []*Item, has func(tag string) bool) *ui.Memo[[]tally] {
	found := ui.NewSignalFunc[[]tally](nil, slices.Equal)
	lib, ids := items[0].Lib, idsOf(items[:min(len(items), suggestMost)])
	ui.Watch(suggestionsChanged.Get, func(_, _ int) {
		ui.OnCleanup(a.ctx.After(60*time.Millisecond, func() {
			go func() {
				var out map[string][]string
				if a.call("tags.suggest", map[string]any{"library": lib, "ids": ids}, &out) != nil {
					return
				}
				var sum tallies
				for _, id := range ids {
					for _, t := range out[id] {
						sum.add(t, 1)
					}
				}
				list := sum.sorted()
				a.post(func() { found.Set(list) })
			}()
		}))
	})
	return ui.NewMemoFunc(func() []tally {
		return slices.DeleteFunc(slices.Clone(found.Get()), func(t tally) bool { return has(t.name) })
	}, slices.Equal)
}

// useTags は lib で付けたタグを、最近使用したタグの先頭に置く。
func (a *App) useTags(lib string, tags []string) {
	list := slices.Clone(a.recents.Peek()[lib])
	for _, t := range tags {
		list = append([]string{t}, slices.DeleteFunc(list, func(o string) bool { return o == t })...)
	}
	a.setRecents(lib, list[:min(len(list), recentKept)])
}

func (a *App) setRecents(lib string, list []string) {
	all := maps.Clone(a.recents.Peek())
	if all == nil {
		all = map[string][]string{}
	}
	all[lib] = list
	a.recents.Set(all)
	a.persist()
}

// tagPanel はタグの追加と削除。左は付いているタグと、推奨タグ・最近使用したタグの札、右はすべてのタグの階層。
func (a *App) tagPanel(items []*Item) {
	if len(items) == 0 {
		return
	}
	l := a.lib(items[0].Lib)
	if l == nil {
		return
	}
	own := ui.NewMemoFunc(func() []tally {
		l.Facts.Get()
		var t tallies
		for _, it := range items {
			for _, tag := range it.Data.Peek().Tags {
				t.add(tag, 1)
			}
		}
		return t.sorted()
	}, slices.Equal)
	have := ui.NewMemoFunc(func() map[string]int {
		out := map[string]int{}
		for _, t := range own.Get() {
			out[t.name] = t.n
		}
		return out
	}, nil)
	ui.Row().Style(s.Dynamic(func() s.Attr { return s.Height(a.tagRoom()) })).Children(func() {
		ui.ScrollView().Style(s.Width(wTagSide), s.Height(s.Fill), s.NoShrink(true), s.Background(cSide), s.Radius(8, 0, 0, 8),
			s.BorderWidth(0, 1, 0, 0), s.BorderColor(cLine)).Children(func() {
			ui.Column().Style(s.Padding(8, 12)).Children(func() { a.tagSide(l, items, own, have) })
		})
		ui.Column().Style(s.Grow(1), s.Basis(0), s.MinWidth(0), s.Height(s.Fill), s.Gap(6), s.Padding(padPanel, padPanel, 0)).Children(func() {
			a.tagTree(l, items, own, have)
		})
	})
}

func (a *App) tagSide(l *Lib, items []*Item, own *ui.Memo[[]tally], have *ui.Memo[map[string]int]) {
	every := func() []*Item { return items }
	has := func(t string) bool { return have.Get()[t] > 0 }
	ui.Column().Style(tagBlock).Children(func() {
		ui.Row().Style(tagHead).Children(func() { ui.Text("設定済みのタグ") })
		ui.Row().Style(factChips).Children(func() {
			rest := a.tagMarks(every, own, panelPartTags, nil)
			ui.Show(func() bool { return rest() > 0 }, func() {
				ui.Text(func() string { return "ほか " + countText(rest()) + " 個" }).Style(chipNote)
			})
			ui.Show(func() bool { return len(own.Get()) == 0 }, func() { ui.Text("なし").Style(chipNote) })
		})
	})

	found := a.suggested(items, has)
	ui.Show(func() bool { return len(found.Get()) > 0 }, func() {
		ui.Column().Style(tagBlock).Children(func() {
			ui.Row().Style(tagHead).Children(func() {
				ui.Icon(icSpark).Style(s.FontSize(12), s.TextColor(cAccentInk))
				ui.Text("推奨タグ")
				ui.Spacer()
				ui.Row().Style(tagLink).OnClick(func() {
					var tags []string
					for _, t := range found.Peek() {
						tags = append(tags, t.name)
					}
					a.setTags(items, tags, true)
				}).Children(func() { ui.Text("すべて追加") })
			})
			ui.Row().Style(factChips).Children(func() {
				ui.For(found.Get, func(t tally) string { return t.name }, func(t tally) {
					note := ""
					switch {
					case l.tagN[t.name] == 0:
						note = "新規"
					case len(items) > 1 && len(items) <= suggestMost:
						note = shareText(t.n, len(items))
					}
					a.newTag(every, t.name, note)
				})
			})
		})
	})

	recent := ui.NewMemoFunc(func() []string {
		counts := l.tagCounts()
		var out []string
		for _, t := range a.recents.Get()[l.ID] {
			if counts[t] > 0 && !has(t) && !slices.ContainsFunc(found.Get(), func(f tally) bool { return f.name == t }) {
				out = append(out, t)
			}
		}
		return out[:min(len(out), recentShown)]
	}, slices.Equal)
	ui.Show(func() bool { return len(recent.Get()) > 0 }, func() {
		ui.Column().Style(tagBlock).Children(func() {
			ui.Row().Style(tagHead).Children(func() { ui.Text("最近使用したタグ") })
			ui.Row().Style(factChips).Children(func() {
				ui.For(recent.Get, func(t string) string { return t }, func(t string) { a.newTag(every, t, "") })
			})
		})
	})
}

// tagPicks は first と now のタグのうち skip でないものを、first の数の多い順に並べた候補。
func tagPicks(first, now map[string]int, skip func(tag string) bool) pickTree {
	var nodes []treeNode
	add := func(t string) {
		if skip(t) {
			return
		}
		up, leaf := splitTag(t)
		if up == "" {
			up = treeTop
		}
		nodes = append(nodes, treeNode{value: t, up: up, label: leaf, path: t, n: now[t]})
	}
	for t := range first {
		add(t)
	}
	for t := range now {
		if _, ok := first[t]; !ok {
			add(t)
		}
	}
	slices.SortFunc(nodes, func(p, q treeNode) int {
		return cmp.Or(cmp.Compare(first[q.value], first[p.value]), cmp.Compare(p.path, q.path))
	})
	return newPickTree(nodes)
}

// tagTree はすべてのタグの階層。押すたびに、すべてに追加とすべてから削除を切り替える。
func (a *App) tagTree(l *Lib, items []*Item, own *ui.Memo[[]tally], have *ui.Memo[map[string]int]) {
	// 選ぶたびに数が変わっても行が動かないよう、開いたときの数の順に並べ、付いた項目がなくなったタグも残す
	first := maps.Clone(l.tagN)
	tree := ui.NewMemoFunc(func() pickTree {
		return tagPicks(first, l.tagCounts(), func(string) bool { return false })
	}, nil)
	open := a.openRows("tags/"+l.ID, nil)
	ui.WatchFunc(own.Get, func(now, prev []tally) {
		var outer []string
		for _, t := range now {
			if !slices.ContainsFunc(prev, func(p tally) bool { return p.name == t.name }) {
				outer = append(outer, tagPaths([]string{t.name})[1:]...)
			}
		}
		if len(outer) > 0 {
			open.reveal(outer)
		}
	}, nil)

	query := ui.NewSignal("")
	toggle := func(t string) { a.setTag(items, t, have.Peek()[t] < len(items)) }
	v := treeView{open: open, kids: kidTags, pick: toggle}
	v.rows = treeRows(tree, v.open, query)
	v.mark = func(t string) checked {
		switch n := have.Get()[t]; {
		case n >= len(items):
			return checkOn
		case n > 0:
			return checkPart
		}
		return checkNone
	}
	v.note = func(t string) string {
		if n := have.Get()[t]; n > 0 && len(items) > 1 {
			return shareText(n, len(items))
		}
		return numberText(tree.Get().at[t].n)
	}
	creating := func() string {
		q := strings.TrimSpace(query.Get())
		if _, ok := tree.Get().at[q]; ok {
			return ""
		}
		return q
	}
	submit := func() {
		q := strings.TrimSpace(query.Peek())
		if _, ok := tree.Peek().at[q]; ok {
			toggle(q)
		} else {
			a.setTag(items, q, true)
		}
		query.Set("")
	}

	ui.SearchField(query).Placeholder("タグを検索または作成").OnSubmit(submit).Label("タグを検索または作成").
		Style(s.Height(hControl), s.FontSize(fsControl), s.NoShrink(true)).Focus()
	ui.Column().Style(s.Grow(1), s.Basis(0), s.MinHeight(0)).Children(func() {
		ui.Show(func() bool { return creating() != "" }, func() {
			ui.Row().Style(pickRow, foldIn).OnClick(submit).Children(func() {
				ui.Icon(icPlus).Style(sideIcon)
				ui.Text(func() string { return "「" + creating() + "」を作成" }).Style(s.Grow(1), s.MinWidth(0), oneLine)
				ui.Text("Enter").Style(kbd)
			})
		})
		ui.Show(func() bool { return len(tree.Get().at) == 0 && creating() == "" }, func() {
			ui.Text("タグはまだありません").Style(s.FontSize(fsMeta), s.TextColor(cMuted), s.Padding(6, 8))
		})
		v.list(padPanel).Style(s.Grow(1), s.Basis(0), s.MinHeight(0), s.Margin(0, -padPanel, 0, 0))
	})
}
