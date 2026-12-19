package main

import (
	"slices"

	"github.com/egoist/mygo/ui"
)

type picks map[string]bool

func newPicks() *ui.Signal[picks] { return ui.NewSignalFunc(picks{}, nil) }

func (a *App) picked(id string) bool { return a.picks.Get()[id] }

func (a *App) pickCount() int { return len(a.picks.Get()) }

// pickedItems は選んでいる項目を一覧の順に返す。
func (a *App) pickedItems() []*Item {
	p := a.picks.Peek()
	if len(p) == 0 {
		return nil
	}
	var out []*Item
	for _, it := range a.order.Peek() {
		if p[it.ID] {
			out = append(out, it)
		}
	}
	return out
}

func idsOf(items []*Item) []string {
	out := make([]string, len(items))
	for i, it := range items {
		out[i] = it.ID
	}
	return out
}

func (a *App) setPicks(ids []string, lead string) {
	p := make(picks, len(ids))
	for _, id := range ids {
		p[id] = true
	}
	a.picks.Set(p)
	a.selected.Set(lead)
	a.gap = -1
}

func (a *App) pickOne(id string) {
	a.anchor = id
	if id == "" {
		a.setPicks(nil, "")
		return
	}
	a.setPicks([]string{id}, id)
}

func (a *App) togglePick(id string) {
	p := make(picks, len(a.picks.Peek())+1)
	for k := range a.picks.Peek() {
		p[k] = true
	}
	lead := id
	if p[id] {
		delete(p, id)
		lead = ""
		for _, it := range a.order.Peek() {
			if p[it.ID] {
				lead = it.ID
			}
		}
	} else {
		p[id] = true
	}
	a.anchor = id
	a.picks.Set(p)
	a.selected.Set(lead)
	a.gap = -1
}

// pickRange は anchor から id までを選ぶ。add なら今の選択に足す。
func (a *App) pickRange(id string, add bool) {
	shown := a.order.Peek()
	from := slices.IndexFunc(shown, func(it *Item) bool { return it.ID == a.anchor })
	to := slices.IndexFunc(shown, func(it *Item) bool { return it.ID == id })
	if to < 0 {
		return
	}
	if from < 0 {
		from = to
		a.anchor = id
	}
	lo, hi := min(from, to), max(from, to)
	p := picks{}
	if add {
		for k := range a.picks.Peek() {
			p[k] = true
		}
	}
	for _, it := range shown[lo : hi+1] {
		p[it.ID] = true
	}
	a.picks.Set(p)
	a.selected.Set(id)
	a.gap = -1
}

func (a *App) pickAll() {
	shown := a.order.Peek()
	if len(shown) == 0 {
		return
	}
	lead := a.selected.Peek()
	if lead == "" {
		lead = shown[0].ID
	}
	a.setPicks(idsOf(shown), lead)
}

// prunePicks は一覧から消えた項目を選択から外す。prev は同じ一覧の前の並びで、一覧の場所や条件が変わったときは nil。
// 選んでいた項目がすべて消えたら、その位置を gap に覚える。
func (a *App) prunePicks(prev []*Item) {
	if prev == nil {
		a.gap = -1
	}
	p := a.picks.Peek()
	if len(p) == 0 {
		return
	}
	shown := map[string]bool{}
	for _, it := range a.order.Peek() {
		shown[it.ID] = true
	}
	keep := picks{}
	for id := range p {
		if shown[id] {
			keep[id] = true
		}
	}
	if len(keep) != len(p) {
		a.picks.Set(keep)
	}
	if sel := a.selected.Peek(); sel != "" && !shown[sel] {
		lead := ""
		for _, it := range a.order.Peek() {
			if keep[it.ID] {
				lead = it.ID
			}
		}
		a.selected.Set(lead)
		if lead == "" {
			a.gap = gapOf(prev, a.order.Peek(), sel)
		}
	}
}

// gapOf は prev にあった id が消えた now での位置。id のあとに続いていた項目のうち、残っている最初のものの位置にする。
func gapOf(prev, now []*Item, id string) int {
	i := slices.IndexFunc(prev, func(it *Item) bool { return it.ID == id })
	if i < 0 {
		return -1
	}
	at := make(map[string]int, len(now))
	for j, it := range now {
		at[it.ID] = j
	}
	for _, it := range prev[i+1:] {
		if j, ok := at[it.ID]; ok {
			return j
		}
	}
	return len(now)
}

// targets は操作の対象。選んでいるものがなければ空。
func (a *App) targets() []*Item {
	items := a.pickedItems()
	if len(items) == 0 {
		if it := a.item(a.selected.Peek()); it != nil {
			return []*Item{it}
		}
	}
	return items
}
