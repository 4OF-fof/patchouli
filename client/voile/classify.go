package main

import (
	"errors"
	"maps"
	"slices"
	"strconv"

	"github.com/4OF-fof/patchouli/sdk/go/core"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"
)

// classifyDraft は分類のページで決めている振り分け。to は項目の ID → 移動先のフォルダの ID で、移動しない項目は入れない。
type classifyDraft struct {
	lib, folder string
	to          map[string]string
}

// classifyGroup は分類のページの 1 つの移動先と、そこへ振り分けた項目。dest が空なら移動しない項目。
type classifyGroup struct {
	dest, name string
	// key は振り分けるキー。なければ空
	key   string
	items []*Item
}

// innerFolders は id のフォルダのすぐ中のフォルダを、サイドバーと同じ順に並べる。
func (l *Lib) innerFolders(id string) []Folder {
	var out []Folder
	for _, r := range folderTree(l.Folders.Get(), nil) {
		if r.F.Parent == id {
			out = append(out, r.F)
		}
	}
	return out
}

// hasLoose は id のフォルダのすぐ中に項目があるか。
func (l *Lib) hasLoose(id string) bool {
	for _, it := range l.items {
		if it.Data.Peek().Folder == id {
			return true
		}
	}
	return false
}

// groups は items を移動先ごとに分ける。移動先はサブフォルダの順に並べ、最後に移動しない項目を置く。項目のない移動先も出す。
func (d *classifyDraft) groups(l *Lib, items []*Item) []classifyGroup {
	dests := l.innerFolders(d.folder)
	at := make(map[string]int, len(dests))
	out := make([]classifyGroup, 0, len(dests)+1)
	for i, f := range dests {
		at[f.ID] = i
		g := classifyGroup{dest: f.ID, name: f.Name}
		if i < 9 {
			g.key = strconv.Itoa(i + 1)
		}
		out = append(out, g)
	}
	stay := classifyGroup{name: "移動しない", key: "0"}
	for _, it := range items {
		if i, ok := at[d.to[it.ID]]; ok {
			out[i].items = append(out[i].items, it)
		} else {
			stay.items = append(stay.items, it)
		}
	}
	return append(out, stay)
}

// openClassify は id のフォルダの分類のページを開く。
func (a *App) openClassify(l *Lib, id string) {
	a.choose(Where{Lib: l.ID, Kind: PlaceClassify, ID: id})
}

// classifyFolder は分類のページを閉じて、分類したフォルダへ戻る。
func (a *App) classifyFolder() {
	if w := a.where.Peek(); w.Kind == PlaceClassify {
		a.choose(Where{Lib: w.Lib, Kind: PlaceFolder, ID: w.ID})
	}
}

// watchClassify は分類のページに入ったら AI に振り分けを聞き、離れたら振り分けを捨てる。
func (a *App) watchClassify() {
	type at struct {
		where  Where
		loaded bool
	}
	ui.Watch(func() at {
		w := a.where.Get()
		l := a.lib(w.Lib)
		return at{w, l != nil && l.Loaded.Get()}
	}, func(now, _ at) {
		w := now.where
		if w.Kind != PlaceClassify {
			a.classify.Set(nil)
			return
		}
		if d := a.classify.Peek(); d != nil && d.lib == w.Lib && d.folder == w.ID || !now.loaded {
			return
		}
		a.classify.Set(nil)
		a.askClassify(w)
	})
}

func (a *App) askClassify(w Where) {
	l := a.lib(w.Lib)
	var ids, into []string
	for _, it := range l.items {
		if it.Data.Peek().Folder == w.ID {
			ids = append(ids, it.ID)
		}
	}
	for _, f := range ui.Untrack(func() []Folder { return l.innerFolders(w.ID) }) {
		into = append(into, f.ID)
	}
	if len(ids) == 0 || len(into) == 0 {
		a.classify.Set(&classifyDraft{lib: w.Lib, folder: w.ID, to: map[string]string{}})
		return
	}
	go func() {
		var out map[string]*string
		err := a.call("folders.suggest", map[string]any{"library": w.Lib, "ids": ids, "into": into}, &out)
		a.post(func() {
			if a.where.Peek() != w {
				return
			}
			if err != nil {
				if !errors.Is(err, core.ErrLost) {
					a.ctx.ToastAction(err.Error(), "設定を開く", func() { a.showCoreWindow("ai") })
				}
				a.classifyFolder()
				return
			}
			to := map[string]string{}
			for id, f := range out {
				if f != nil {
					to[id] = *f
				}
			}
			a.classify.Set(&classifyDraft{lib: w.Lib, folder: w.ID, to: to})
		})
	}()
}

// assignTo は items の移動先を dest にする。dest が空なら移動しない。分類しているフォルダのすぐ中にない項目は変えない。
func (a *App) assignTo(items []*Item, dest string) {
	d := a.classify.Peek()
	if d == nil {
		return
	}
	to := maps.Clone(d.to)
	for _, it := range items {
		if it.Lib != d.lib || it.Data.Peek().Folder != d.folder {
			continue
		}
		if dest == "" {
			delete(to, it.ID)
		} else {
			to[it.ID] = dest
		}
	}
	a.classify.Set(&classifyDraft{lib: d.lib, folder: d.folder, to: to})
}

// classifyDrop は分類のページで、項目をサブフォルダへ落としたら移動先を変える。変えたら true。
func (a *App) classifyDrop(items []*Item, lib, folder string) bool {
	d := a.classify.Peek()
	if d == nil || a.where.Peek().Kind != PlaceClassify || lib != d.lib {
		return false
	}
	l := a.lib(lib)
	if l == nil || !slices.ContainsFunc(l.innerFolders(d.folder), func(f Folder) bool { return f.ID == folder }) {
		return false
	}
	a.assignTo(items, folder)
	return true
}

// classifyTally は移動先ごとの、振り分けた項目の数。分類のページのほかでは nil。
func (a *App) classifyTally() map[string]int {
	d := a.classify.Get()
	if d == nil || a.where.Get().Kind != PlaceClassify {
		return nil
	}
	l := a.lib(d.lib)
	if l == nil {
		return nil
	}
	out := map[string]int{}
	for _, g := range d.groups(l, a.order.Get()) {
		if g.dest != "" && len(g.items) > 0 {
			out[g.dest] = len(g.items)
		}
	}
	return out
}

// classifyFlow は分類のページの格子。移動先ごとに見出しの行を置き、その下に項目を詰める。
func (a *App) classifyFlow(l *Lib, items []*Item, left, width, target float32) flow[folderLine] {
	out := flow[folderLine]{at: map[string]int{}}
	out.rows = append(out.rows, folderLine{jrow: jrow{key: "top", pad: padGrid - gapGrid}})
	if d := a.classify.Get(); d != nil {
		for i, g := range d.groups(l, items) {
			key := "head:" + g.dest + ":" + strconv.Itoa(i) + ":" + strconv.Itoa(len(g.items)) + ":" + strconv.Itoa(int(left))
			out.rows = append(out.rows, folderLine{jrow: jrow{key: key}, left: left, w: width,
				head: &classifyHead{dest: g.dest, name: g.name, key: g.key, n: len(g.items), first: i == 0}})
			for _, r := range justify(g.items, left, width, target).rows {
				if len(r.cells) > 0 {
					out.rows = append(out.rows, folderLine{jrow: r})
				}
			}
		}
	}
	out.rows = append(out.rows, folderLine{jrow: jrow{key: "bottom", pad: padGrid}})
	for i, r := range out.rows {
		for _, id := range r.ids() {
			out.at[id] = i
		}
	}
	return out
}

// classifyHead は分類のページの、移動先の見出し。
type classifyHead struct {
	dest, name, key string
	n               int
	first           bool
}

var (
	headLine = s.Of(rowC, s.Gap(8), s.Height(32), s.Padding(0, 6), s.Radius(rMd),
		s.BorderWidth(1), s.BorderColor(s.Transparent), faceMotion)
	stayChip = s.Of(tagChip, s.Background(s.Transparent), s.BorderColor(cLineStrong), s.TextColor(cInk2))
)

// classifyHeadView は移動先の見出し。選んだ項目を落とすと、その移動先に変える。
func (a *App) classifyHeadView(h *classifyHead, left, width float32) {
	top := float32(12)
	if h.first {
		top = 0
	}
	over := ui.NewSignal(false)
	el := ui.Row().Style(headLine, s.Width(width+12), s.Margin(top, 0, 0, left-6), s.When(over.Get, crumbOver))
	el.OnFileDragOver(func(on bool) { over.Set(on && a.dragging != nil) }).
		OnFileDrop(func([]string) {
			over.Set(false)
			if items := a.dragging; items != nil {
				a.dragging = nil
				a.assignTo(items, h.dest)
			}
		}).
		OnDataDragOver(func(_ transfer.Offer, on bool) { over.Set(on) }).
		OnDataDrop(transfer.DropOptions{Formats: []transfer.Format{itemsFormat}}, func(d transfer.Drop) {
			over.Set(false)
			a.dragging = nil
			a.assignTo(a.droppedItems(d), h.dest)
		})
	el.Children(func() {
		chip, icon := folderChip, icFolder
		if h.dest == "" {
			chip, icon = stayChip, icClose
		}
		ui.Row().Style(chip).Children(func() {
			ui.Icon(icon).Style(s.FontSize(12), s.NoShrink(true))
			ui.Text(h.name).Style(s.MinWidth(0), oneLine)
		})
		ui.Text(countText(h.n)).Style(crumbText)
		if h.key != "" {
			ui.Box().Style(kbd).Children(func() { ui.Text(h.key) })
		}
	})
}

// classifyKey は分類のページで、数字で選んでいる項目の移動先を変え、M で移動先のメニューを開く。
func (a *App) classifyKey(ev ui.KeyEvent) bool {
	if ev.Mods != 0 || a.where.Peek().Kind != PlaceClassify {
		return false
	}
	items := a.targets()
	d := a.classify.Peek()
	l := a.lib(a.where.Peek().Lib)
	if len(items) == 0 || d == nil || l == nil {
		return false
	}
	switch {
	case ev.Key == ui.KeyM:
		if a.destOpen != nil {
			a.destOpen.Set(true)
		}
		return true
	case ev.Key == ui.Key0:
		a.assignTo(items, "")
		return true
	case ev.Key >= ui.Key1 && ev.Key <= ui.Key9:
		if dests := l.innerFolders(d.folder); int(ev.Key-ui.Key1) < len(dests) {
			a.assignTo(items, dests[ev.Key-ui.Key1].ID)
		}
		return true
	}
	return false
}

// destMenu は選んでいる項目の移動先を選ぶメニュー。
func (a *App) destMenu(m *ui.Menu) {
	d := a.classify.Peek()
	items := a.targets()
	if d == nil || len(items) == 0 {
		return
	}
	l := a.lib(d.lib)
	if l == nil {
		return
	}
	now := d.to[items[0].ID]
	for _, it := range items[1:] {
		if d.to[it.ID] != now {
			now = "\x00"
		}
	}
	for i, f := range l.innerFolders(d.folder) {
		row := m.Item(f.Name).Radio(now == f.ID).OnClick(func() { a.assignTo(items, f.ID) })
		if i < 9 {
			row.Shortcut(0, ui.Key1+ui.Key(i))
		}
	}
	m.Separator()
	m.Item("移動しない").Radio(now == "").Shortcut(0, ui.Key0).OnClick(func() { a.assignTo(items, "") })
}

var destButton = s.Of(rowC, s.Gap(6), s.Height(hControl), s.Padding(0, 10), s.Radius(rMd), s.NoShrink(true),
	s.FontSize(fsControl), s.TextColor(cInk2), pressFace)

// classifyActions は分類のページの上の帯の右の、移動先の変更・キャンセル・移動のボタン。
func (a *App) classifyActions() {
	moving := func() int {
		n := 0
		for _, v := range a.classifyCount.Get() {
			n += v
		}
		return n
	}
	ui.Show(func() bool { return len(a.picks.Get()) > 0 || a.selected.Get() != "" }, func() {
		btn := ui.Row().Style(destButton, fadeSwap).Label("移動先を変更").Tooltip("移動先を変更（M）")
		a.destOpen = dropMenu(btn, ui.SideBottom, s.End, a.destMenu)
		btn.Style(s.When(a.destOpen.Get, iconButtonOn)).Children(func() {
			ui.Text(func() string { return countText(max(1, a.pickCount())) + " 件を選択" }).ContentTransition(rollText)
			ui.Icon(icChevD).Style(s.FontSize(12))
		})
	})
	ui.Button("キャンセル").Style(s.Margin(0, 0, 0, 4)).OnClick(a.classifyFolder)
	ui.PrimaryButton(func() string { return countText(moving()) + " 件を移動" }).
		Disabled(func() bool { return moving() == 0 }).
		OnClick(a.applyClassify)
	a.detailButton()
}

// applyClassify は振り分けたとおりに移動し、分類したフォルダへ戻る。元に戻すと、すべて分類したフォルダへ戻す。
func (a *App) applyClassify() {
	w := a.where.Peek()
	d := a.classify.Peek()
	l := a.lib(w.Lib)
	if d == nil || l == nil {
		return
	}
	var moves []classifyGroup
	var all []string
	for _, g := range d.groups(l, a.order.Peek()) {
		if g.dest != "" && len(g.items) > 0 {
			moves = append(moves, g)
			all = append(all, idsOf(g.items)...)
		}
	}
	if len(all) == 0 {
		return
	}
	lib, folder := w.Lib, w.ID
	a.classifyFolder()
	go a.confirmed(func(purge bool) error {
		for _, g := range moves {
			p := map[string]any{"library": lib, "ids": idsOf(g.items), "folder": g.dest, "purgeTrashed": purge}
			if err := a.call("items.move", p, nil); err != nil {
				return err
			}
		}
		return nil
	}, func(err error) {
		if err != nil {
			a.fail("移動に失敗しました", err)
			return
		}
		id := a.pushUndo(lib, func() error {
			return a.call("items.move", map[string]any{"library": lib, "ids": all, "folder": folder, "purgeTrashed": false}, nil)
		})
		a.ctx.ToastAction(countText(len(all))+" 件を移動しました", "元に戻す", func() { a.undoStep(id) })
	})
}

// classifying は AI の振り分けを待っているあいだのページ。
func (a *App) classifying() {
	ui.Column().Style(a.paneFill(), center).Children(func() {
		ui.Column().Style(stateCard).Children(func() {
			ui.Box().Style(stateIcon, s.Background(s.Transparent)).Children(func() { ui.Spinner().Style(s.Width(24), s.Height(24)) })
			ui.Text("分類しています").Style(stateHead)
		})
	})
}
