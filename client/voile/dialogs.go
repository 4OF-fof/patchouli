package main

import (
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

type moveReq struct{ items []*Item }

type renameReq struct{ items []*Item }

type dialogs struct {
	alertOpen  *ui.Signal[bool]
	alertTitle *ui.Signal[string]
	alertText  *ui.Signal[string]
	alertOK    *ui.Signal[string]
	alertRun   func()

	move   *ui.Signal[*moveReq]
	rename *ui.Signal[*renameReq]
	// moveOpen はライブラリの ID ごとの、移動先の木で開いているフォルダ。Voile を閉じるまで覚える
	moveOpen map[string]picks
}

func newDialogs() dialogs {
	return dialogs{
		alertOpen:  ui.NewSignal(false),
		alertTitle: ui.NewSignal(""),
		alertText:  ui.NewSignal(""),
		alertOK:    ui.NewSignal(""),
		move:       ui.NewSignal[*moveReq](nil),
		rename:     ui.NewSignal[*renameReq](nil),
		moveOpen:   map[string]picks{},
	}
}

var (
	dlgPanel = s.Of(s.Padding(20), s.Gap(14), dialogIn)
	dlgTitle = s.Of(s.FontSize(fsTitle), s.FontWeight(s.Bold), s.TextColor(cInk))
	dlgLabel = s.Of(s.FontSize(fsMeta), s.FontWeight(s.Medium), s.TextColor(cInk2))
	dlgFoot  = s.Of(rowC, s.Gap(8), s.Justify(s.End), s.Padding(4, 0, 0))
	pickRow  = s.Of(rowC, s.Height(hSideRow), s.NoShrink(true), s.Gap(8), s.Padding(0, 8), s.Radius(rMd),
		s.FontSize(fsControl), s.TextColor(cInk2), pressFace, oneLine)
	checkBox = s.Of(s.Width(16), s.Height(16), s.Radius(rSm), center, s.NoShrink(true), s.FontSize(12),
		s.BorderWidth(1), s.BorderColor(cLineStrong), s.TextColor(cPaper), faceMotion)
	checkBoxOn = s.Of(s.Background(cAccent), s.BorderColor(cAccent))
)

// checkMark は続けて選べる行の頭の印。icon が nil なら印を出さない。
func checkMark(icon func() *ui.SVG) {
	ui.Box().Style(checkBox, s.When(func() bool { return icon() != nil }, checkBoxOn)).Children(func() {
		ui.DynamicOn(icon, func(i *ui.SVG) {
			if i != nil {
				ui.Icon(i).Style(popIn)
			}
		})
	})
}

// dialogsView は確かめ・移動・名前の変更のダイアログを置く。
func (a *App) dialogsView() {
	d := a.dlg
	a.confirmDialog()
	ui.DialogFor(d.move, func(r *moveReq, panel ui.Element) { a.moveDialog(r, panel) })
	ui.DialogFor(d.rename, func(r *renameReq, panel ui.Element) {
		if len(r.items) == 1 {
			a.renameDialog(r.items[0], panel)
		} else {
			a.batchRenameDialog(r.items, panel)
		}
	})
}

func (a *App) alert(title, text, ok string, run func()) {
	d := a.dlg
	d.alertTitle.Set(title)
	d.alertText.Set(text)
	d.alertOK.Set(ok)
	a.dlg.alertRun = run
	d.alertOpen.Set(true)
}

// askPurge は完全に削除する前に確かめる。ids が nil なら削除済みのすべて。
func (a *App) askPurge(lib string, items []*Item) {
	if lib == "" {
		return
	}
	title := "削除済みの項目をすべて完全に削除しますか？"
	label := "削除済みの項目"
	var ids []string
	if items != nil {
		ids = idsOf(items)
		label = nameOrCount(items)
		title = label + "を完全に削除しますか？"
	}
	a.alert(title, "ライブラリから削除され、元に戻せません。", "完全に削除", func() { a.purge(lib, ids, label) })
}

func (a *App) askPurgeSame(names []string, then func()) {
	quoted := make([]string, 0, min(len(names), 3))
	for _, n := range names[:min(len(names), 3)] {
		quoted = append(quoted, "「"+n+"」")
	}
	text := "削除済みに同じ名前の項目（" + strings.Join(quoted, "") + "）があります。完全に削除してから続行します。"
	if len(names) > 3 {
		text = fmt.Sprintf("削除済みに同じ名前の項目（%s ほか %d 件）があります。完全に削除してから続行します。", strings.Join(quoted, ""), len(names)-3)
	}
	a.alert("削除済みの項目を完全に削除しますか？", text, "完全に削除して続行", then)
}

func (a *App) openMove(items []*Item) {
	items = slices.DeleteFunc(slices.Clone(items), func(it *Item) bool { return it.Trashed })
	if len(items) > 0 {
		a.dlg.move.Set(&moveReq{items: items})
	}
}

func (a *App) openRename(items []*Item) {
	items = slices.DeleteFunc(slices.Clone(items), func(it *Item) bool { return it.Trashed })
	if len(items) > 0 {
		a.dlg.rename.Set(&renameReq{items: items})
	}
}

const noTarget = "\x00"

func (a *App) moveDialog(r *moveReq, panel ui.Element) {
	lib := r.items[0].Lib
	l := a.lib(lib)
	if l == nil {
		return
	}
	title := nameOrCount(r.items) + "をフォルダへ移動"
	panel.Label(title).Style(dlgPanel, s.Width(440))
	query := ui.NewSignal("")
	target := ui.NewSignal(noTarget)
	close := func() { a.dlg.move.Set(nil) }
	run := func() {
		if t := target.Peek(); t != noTarget {
			close()
			a.moveItems(r.items, t)
		}
	}
	words := func() string { return strings.ToLower(strings.TrimSpace(query.Get())) }
	found := ui.NewMemoFunc(func() []Folder {
		q := words()
		if q == "" {
			return nil
		}
		var out []Folder
		for _, fr := range folderTree(l.Folders.Get(), nil) {
			if strings.Contains(strings.ToLower(fr.F.Name), q) {
				out = append(out, fr.F)
			}
		}
		return out
	}, nil)
	tree := a.newMoveTree(l, r.items, target, run)
	// 探して選んだフォルダも、木に戻ったときに見えるようにする
	ui.Watch(words, func(q, _ string) {
		if q == "" {
			tree.reveal(target.Peek())
		}
	})
	// 作ったフォルダは一覧に届いてから選び、名前の入力に入る
	making := ui.NewSignal(false)
	made := ui.NewSignal("")
	ui.Watch(func() bool { _, ok := tree.index.Get().byID[made.Get()]; return ok }, func(ok, _ bool) {
		if ok {
			id := made.Peek()
			made.Set("")
			making.Set(false)
			target.Set(id)
			query.Set("")
			tree.reveal(id)
			tree.naming.Set(naming{id: id, text: tree.index.Peek().byID[id].Name, typing: true})
		}
	})
	create := func() {
		parent := target.Peek()
		if parent == noTarget {
			parent = ""
		}
		making.Set(true)
		a.createFolder(lib, parent, "新しいフォルダ", func(id string) {
			made.Set(id)
			making.Set(id != "")
		})
	}

	ui.Text(title).Style(dlgTitle)
	ui.SearchField(query).Placeholder("フォルダを検索").Label("フォルダを検索").Style(s.Height(hControl), s.FontSize(fsControl)).Focus()
	ui.Show(func() bool { return words() != "" }, func() {
		ui.List(found.Get, func(f Folder) string { return f.ID }, func(f Folder, _ ui.ListRow) {
			targetRow(target, targetOf{id: f.ID, parent: parentPath(f), name: func() string { return f.Name }, icon: icFolder}, run)
		}).RowHeight(hSideRow).RowStyle(s.Padding(0, 8)).Style(s.Height(moveListH), s.Margin(0, -8))
	}, func() {
		ui.ScrollView().Style(s.Height(moveListH), s.Margin(0, -8)).Children(func() {
			ui.Column().Style(s.Padding(0, 8)).Children(func() {
				targetRow(target, targetOf{name: func() string { return "フォルダなし" }, icon: icGrid, mark: noTwist}, run)
				tree.rows("", 0)
			})
		})
	})
	ui.Row().Style(dlgFoot).Children(func() {
		ui.Row().Style(rowC, s.Gap(4), s.Height(hControl), s.Padding(0, 8), s.Radius(rMd), s.FontSize(fsControl), s.TextColor(cInk2),
			s.NoShrink(true), pressFace).Disabled(making.Get).OnClick(create).Children(func() {
			ui.Icon(icPlus).Style(s.FontSize(13))
			ui.Text("新しいフォルダ")
		})
		ui.Spacer()
		ui.Button("キャンセル").OnClick(close)
		tree.ok = ui.PrimaryButton(func() string {
			t := target.Get()
			switch t {
			case noTarget:
				return "移動"
			case "":
				return "フォルダなしに移動"
			}
			return "「" + shorten(tree.name(t), 15) + "」に移動"
		}).Disabled(func() bool { return target.Get() == noTarget }).OnClick(run).Style(s.NoShrink(true), oneLine)
	})
}

// shorten は半角で width 文字ぶんを超える名前の後ろを省略する。
func shorten(name string, width int) string {
	w := 0
	for i, r := range name {
		w++
		if r > 0x2e7f {
			w++
		}
		if w > width {
			return name[:i] + "…"
		}
	}
	return name
}

const moveListH = 300

// targetOf は移動先の行。mark は行の頭に置くもので、検索の結果では nil。title は名前の代わりに置くもので、なければ name を出す。
type targetOf struct {
	id, parent string
	name       func() string
	depth      int
	icon       *ui.SVG
	mark       func()
	title      func()
}

func targetRow(target *ui.Signal[string], t targetOf, run func()) ui.Element {
	on := func() bool { return target.Get() == t.id }
	return ui.Row().Style(pickRow, s.Padding(0, 8, 0, float32(8+t.depth*14)), s.When(on, sideRowOn)).
		Label(func() string { return t.parent + t.name() }).
		OnPointer(func(ev ui.PointerEvent) {
			if ev.Kind == ui.PointerPress && ev.Button == 0 {
				target.Set(t.id)
				if ev.Clicks >= 2 {
					run()
				}
			}
		}).OnClick(func() {}).Children(func() {
		if t.mark != nil {
			t.mark()
		}
		color := cFolder
		if t.id == "" {
			color = cMuted
		}
		ui.Icon(t.icon).Style(sideIcon, s.TextColor(color))
		ui.Row().Style(rowC, s.Gap(4), s.Grow(1), s.MinWidth(0)).Children(func() {
			if t.parent != "" {
				ui.Text(t.parent).Style(s.TextColor(cMuted), s.MinWidth(0), s.Shrink(1), oneLine)
			}
			if t.title != nil {
				t.title()
				return
			}
			ui.Text(t.name).Style(s.MinWidth(0), s.Shrink(1), oneLine)
		})
	})
}

func noTwist() { ui.Box().Style(tagMark) }

type folderIndex struct {
	kids map[string][]string
	byID map[string]Folder
}

// moveTree は移動先を選ぶフォルダの木。子のあるフォルダは行の頭の矢印で開閉する。
type moveTree struct {
	a      *App
	lib    string
	index  *ui.Memo[folderIndex]
	open   *ui.Signal[picks]
	target *ui.Signal[string]
	naming *ui.Signal[naming]
	run    func()
	els    map[string]ui.Element
	// ok は移動のボタン。名前を付け終えたら、続けて Enter で移動できるようにフォーカスを渡す
	ok ui.Element
}

// naming は名前を付けているフォルダ。typing が false なら入力を終え、コアに変えてもらっているあいだ text を先に出す。
type naming struct {
	id, text string
	typing   bool
}

func (a *App) newMoveTree(l *Lib, items []*Item, target *ui.Signal[string], run func()) *moveTree {
	t := &moveTree{a: a, lib: l.ID, target: target, naming: ui.NewSignal(naming{}), run: run, els: map[string]ui.Element{}}
	t.index = ui.NewMemoFunc(func() folderIndex {
		x := folderIndex{kids: map[string][]string{}, byID: map[string]Folder{}}
		for _, f := range l.Folders.Get() {
			x.kids[f.Parent] = append(x.kids[f.Parent], f.ID)
			x.byID[f.ID] = f
		}
		return x
	}, nil)
	at := items[0].Data.Peek().Folder
	if slices.ContainsFunc(items, func(it *Item) bool { return it.Data.Peek().Folder != at }) {
		at = ""
	}
	t.open = ui.NewSignalFunc(a.dlg.moveOpen[l.ID].with(t.outer(at)), nil)
	a.dlg.moveOpen[l.ID] = t.open.Peek()
	return t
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

// outer は id のフォルダの外側のフォルダを、内側から順に返す。
func (t *moveTree) outer(id string) []string {
	var out []string
	byID := t.index.Peek().byID
	for p := byID[id].Parent; p != ""; p = byID[p].Parent {
		out = append(out, p)
	}
	return out
}

func (t *moveTree) setOpen(p picks) {
	t.open.Set(p)
	t.a.dlg.moveOpen[t.lib] = p
}

func (t *moveTree) toggle(id string) {
	now := t.open.Peek()
	if !now[id] {
		t.setOpen(now.with([]string{id}))
		return
	}
	p := maps.Clone(now)
	delete(p, id)
	t.setOpen(p)
	// 選んでいるフォルダがたたまれて見えなくなるときは、たたんだフォルダを選び直す
	if slices.Contains(t.outer(t.target.Peek()), id) {
		t.target.Set(id)
	}
}

// reveal は id のフォルダまでの親を開き、見える所まで送る。
func (t *moveTree) reveal(id string) {
	if _, ok := t.index.Peek().byID[id]; !ok {
		return
	}
	t.setOpen(t.open.Peek().with(t.outer(id)))
	show := func() {
		if el := t.els[id]; el.Valid() {
			anim := springGlide
			el.ScrollIntoView(ui.ScrollIntoViewOptions{Animation: &anim, NearestContainer: true})
		}
	}
	// 開いている途中は送れる範囲がまだ短いので、開き終わるころにもう一度送る
	t.a.ctx.After(16*time.Millisecond, show)
	t.a.ctx.After(springSoft.Spring.Duration, show)
}

// rename は名前を変える。断られたら、打った名前のまま入力に戻す。
func (t *moveTree) rename(id, to string) {
	if to == "" || to == t.index.Peek().byID[id].Name {
		t.naming.Set(naming{})
		return
	}
	sent := naming{id: id, text: to}
	t.naming.Set(sent)
	t.a.renameFolder(t.lib, id, to, func(ok bool) {
		if t.naming.Peek() != sent {
			return
		}
		if ok {
			t.naming.Set(naming{})
			t.reveal(id)
		} else {
			t.naming.Set(naming{id: id, text: to, typing: true})
		}
	})
}

func (t *moveTree) name(id string) string {
	if n := t.naming.Get(); n.id == id {
		return n.text
	}
	return t.index.Get().byID[id].Name
}

// title はフォルダの名前。名前を付けているあいだは入力にする。
func (t *moveTree) title(id string, name func() string) {
	ui.Show(func() bool { n := t.naming.Get(); return n.typing && n.id == id }, func() {
		d := newDraft(t.naming.Peek().text, false, func(v string) { t.rename(id, v) }, func(byKey bool) {
			if n := t.naming.Peek(); n.typing && n.id == id {
				t.naming.Set(naming{})
			}
			if byKey {
				t.a.ctx.After(16*time.Millisecond, func() {
					if t.ok.Valid() {
						t.ok.Focus()
					}
				})
			}
		})
		// 入力の中を押しても、行の選択と、ダブルクリックでの移動を起こさない
		ui.Box().Style(s.Grow(1), s.MinWidth(0)).OnPointer(func(ui.PointerEvent) {}).Children(func() {
			in := ui.TextInput(d.text).OnTextKey(d.key)
			in.Label("フォルダの名前").Style(inlineEdit, s.Margin(0, 0, 0, -7), s.Width(s.Fill), s.Height(24), s.FontSize(fsControl)).OnFocus(d.focus)
			in.SetTextSelection(0, len([]rune(d.text.Peek())))
			in.Focus()
		})
	}, func() {
		ui.Text(name).Style(s.MinWidth(0), s.Shrink(1), oneLine)
	})
}

func (t *moveTree) rows(parent string, depth int) {
	ui.For(func() []string { return t.index.Get().kids[parent] }, func(id string) string { return id }, func(id string) {
		kids := func() bool { return len(t.index.Get().kids[id]) > 0 }
		on := func() bool { return t.open.Get()[id] }
		name := func() string { return t.name(id) }
		ui.Column().Style(foldIn).Children(func() {
			t.els[id] = targetRow(t.target, targetOf{
				id: id, name: name, depth: depth, icon: icFolder, title: func() { t.title(id, name) },
				mark: func() {
					ui.Show(kids, func() {
						ui.Box().Style(tagKids, s.When(on, s.Rotate(90))).
							Tooltip(func() string {
								if on() {
									return "子のフォルダを閉じる"
								}
								return "子のフォルダを表示"
							}).
							OnPointer(func(ui.PointerEvent) {}).
							OnClick(func() { t.toggle(id) }).Children(func() { ui.Icon(icChevR) })
					}, noTwist)
				},
			}, t.run)
			ui.Show(func() bool { return on() && kids() }, func() {
				ui.Column().Style(foldIn).Children(func() { t.rows(id, depth+1) })
			})
		})
	})
}

// folderTree はフォルダを木の順に並べる。open が nil ならすべて開く。
func folderTree(folders []Folder, open map[string]bool) []folderRow {
	kids := map[string][]Folder{}
	for _, f := range folders {
		kids[f.Parent] = append(kids[f.Parent], f)
	}
	var out []folderRow
	var walk func(parent string, depth int)
	walk = func(parent string, depth int) {
		for _, f := range kids[parent] {
			out = append(out, folderRow{F: f, Depth: depth, Kids: len(kids[f.ID]) > 0})
			if open == nil || open[f.ID] {
				walk(f.ID, depth+1)
			}
		}
	}
	walk("", 0)
	return out
}

func (a *App) renameDialog(it *Item, panel ui.Element) {
	panel.Label("名前を変更").Style(dlgPanel, s.Width(400))
	name := ui.NewSignal(it.Data.Peek().Name)
	close := func() { a.dlg.rename.Set(nil) }
	run := func() {
		close()
		a.renameItems([]*Item{it}, []string{name.Peek()})
	}
	ui.Text("名前を変更").Style(dlgTitle)
	in := ui.TextInput(name).OnSubmit(run)
	in.Label("名前").Style(s.Height(hControl), s.FontSize(fsControl))
	in.SetTextSelection(0, len([]rune(name.Peek())))
	in.Focus()
	if ext := it.Data.Peek().Ext; ext != "" && !it.Data.Peek().Note {
		ui.Text("拡張子（."+ext+"）は変わりません。").Style(s.FontSize(fsMeta), s.TextColor(cMuted))
	}
	ui.Row().Style(dlgFoot).Children(func() {
		ui.Button("キャンセル").OnClick(close)
		ui.PrimaryButton("変更").Disabled(func() bool { return strings.TrimSpace(name.Get()) == "" }).OnClick(run)
	})
}

const (
	tokNumber = "{番号}"
	tokName   = "{元の名前}"
)

func batchNames(items []*Item, pattern string, start, digits int) []string {
	out := make([]string, len(items))
	for i, it := range items {
		n := strconv.Itoa(start + i)
		for len(n) < digits {
			n = "0" + n
		}
		out[i] = strings.ReplaceAll(strings.ReplaceAll(pattern, tokNumber, n), tokName, it.Data.Peek().Name)
	}
	return out
}

func (a *App) batchRenameDialog(items []*Item, panel ui.Element) {
	title := fmt.Sprintf("%s 件の名前をまとめて変更", countText(len(items)))
	panel.Label(title).Style(dlgPanel, s.Width(560))
	pattern := ui.NewSignal(tokName + "_" + tokNumber)
	startText := ui.NewSignal("1")
	digits := ui.NewSignal(1)
	start := func() int {
		n, err := strconv.Atoi(strings.TrimSpace(startText.Get()))
		if err != nil {
			return 1
		}
		return n
	}
	names := ui.NewMemoFunc(func() []string { return batchNames(items, pattern.Get(), start(), digits.Get()+1) }, slices.Equal)
	close := func() { a.dlg.rename.Set(nil) }
	run := func() {
		close()
		a.renameItems(items, names.Peek())
	}

	ui.Text(title).Style(dlgTitle)
	ui.Column().Style(s.Gap(6)).Children(func() {
		ui.Text("名前の形").Style(dlgLabel)
		in := ui.TextInput(pattern).OnSubmit(run)
		in.Label("名前の形").Style(s.Height(hControl), s.FontSize(fsControl))
		in.Focus()
		ui.Row().Style(rowC, s.Gap(6)).Children(func() {
			ui.Text("挿入").Style(s.FontSize(fsTiny), s.TextColor(cMuted))
			for _, tok := range []string{tokNumber, tokName} {
				ui.Row().Style(tagChip, pressFace).OnClick(func() {
					st, en := in.TextSelection()
					in.ReplaceText(st, en, tok)
					in.Focus()
				}).Children(func() { ui.Text(strings.Trim(tok, "{}")) })
			}
		})
	})
	ui.Row().Style(s.Gap(16)).Children(func() {
		ui.Column().Style(s.Gap(6)).Children(func() {
			ui.Text("番号の始まり").Style(dlgLabel)
			ui.TextInput(startText).Label("番号の始まり").Style(s.Width(100), s.Height(hControl), s.FontSize(fsControl))
		})
		ui.Column().Style(s.Gap(6)).Children(func() {
			ui.Text("桁数").Style(dlgLabel)
			ui.Segmented(digits, "1", "2", "3").Label("桁数")
		})
	})
	ui.Column().Style(s.Gap(6)).Children(func() {
		ui.Text("変更後").Style(dlgLabel)
		ui.Column().Style(s.Radius(rMd), s.BorderWidth(1), s.BorderColor(cLine), s.Overflow(s.Clip)).Children(func() {
			ui.For(func() []int {
				n := min(len(items), 4)
				out := make([]int, n)
				for i := range n {
					out[i] = i
				}
				return out
			}, func(i int) int { return i }, func(i int) {
				d := items[i].Data.Peek()
				ext := ""
				if !d.Note && d.Ext != "" {
					ext = "." + d.Ext
				}
				ui.Row().Style(rowC, s.Height(30), s.Padding(0, 10), s.Gap(10), s.FontSize(fsControl),
					s.When(func() bool { return i > 0 }, s.BorderWidth(1, 0, 0, 0)), s.BorderColor(cLine)).Children(func() {
					ui.Text(titleOf(d)).Style(s.Width(s.Percent(50)), s.TextColor(cMuted), oneLine)
					ui.Text(func() string { return names.Get()[i] + ext }).Style(s.Grow(1), s.TextColor(cInk), oneLine)
				})
			})
		})
		if len(items) > 4 {
			ui.Text(fmt.Sprintf("ほか %d 件", len(items)-4)).Style(s.FontSize(fsTiny), s.TextColor(cMuted))
		}
	})
	ui.Row().Style(dlgFoot).Children(func() {
		ui.Button("キャンセル").OnClick(close)
		ui.PrimaryButton("名前を変更").OnClick(run)
	})
}

// tagPanel はタグの追加と削除。押すたびに、すべてに追加とすべてから削除を切り替える。
func (a *App) tagPanel(items []*Item) {
	if len(items) == 0 {
		return
	}
	l := a.lib(items[0].Lib)
	if l == nil {
		return
	}
	query := ui.NewSignal("")
	type tagState struct {
		tag  string
		have int
	}
	rows := ui.NewMemoFunc(func() []tagState {
		q := strings.ToLower(strings.TrimSpace(query.Get()))
		count := map[string]int{}
		for _, it := range items {
			for _, t := range it.Data.Get().Tags {
				count[t]++
			}
		}
		var out []tagState
		seen := map[string]bool{}
		add := func(t string) {
			if seen[t] || q != "" && !strings.Contains(strings.ToLower(t), q) {
				return
			}
			seen[t] = true
			out = append(out, tagState{t, count[t]})
		}
		for _, it := range items {
			for _, t := range it.Data.Get().Tags {
				add(t)
			}
		}
		for _, t := range l.Tags.Get() {
			add(t.Tag)
		}
		return out
	}, slices.Equal)
	creating := func() string {
		q := strings.TrimSpace(query.Get())
		if q == "" || slices.ContainsFunc(rows.Get(), func(r tagState) bool { return r.tag == q }) {
			return ""
		}
		return q
	}
	toggle := func(t string, have int) {
		a.setTag(items, t, have < len(items))
	}
	submit := func() {
		q := strings.TrimSpace(query.Peek())
		if q == "" {
			return
		}
		r := rows.Peek()
		if i := slices.IndexFunc(r, func(x tagState) bool { return x.tag == q }); i >= 0 {
			toggle(r[i].tag, r[i].have)
		} else {
			a.setTag(items, q, true)
		}
		query.Set("")
	}

	ui.TextInput(query).Placeholder("タグを検索または作成").OnSubmit(submit).Label("タグを検索または作成").
		Style(s.Height(hControl), s.FontSize(fsControl), s.Margin(0, 0, 4)).Focus()
	ui.ScrollView().Style(s.MaxHeight(280)).Children(func() {
		ui.Column().Children(func() {
			ui.Show(func() bool { return creating() != "" }, func() {
				ui.Row().Style(pickRow, foldIn).OnClick(submit).Children(func() {
					ui.Icon(icPlus).Style(sideIcon)
					ui.Text(func() string { return "「" + creating() + "」を作成" }).Style(s.Grow(1), oneLine)
					ui.Text("Enter").Style(kbd)
				})
			})
			ui.For(rows.Get, func(r tagState) string { return r.tag }, func(r tagState) {
				have := func() int {
					n := 0
					for _, it := range items {
						if slices.Contains(it.Data.Get().Tags, r.tag) {
							n++
						}
					}
					return n
				}
				ui.Row().Style(pickRow).Label(r.tag).OnClick(func() { toggle(r.tag, have()) }).Children(func() {
					checkMark(func() *ui.SVG {
						switch n := have(); {
						case n == len(items):
							return icCheck
						case n > 0:
							return icMinus
						}
						return nil
					})
					ui.Text(r.tag).Style(s.Grow(1), oneLine)
					if len(items) > 1 {
						ui.Text(func() string {
							if n := have(); n > 0 {
								return fmt.Sprintf("%d / %d", n, len(items))
							}
							return ""
						}).Style(sideCount)
					}
				})
			})
			ui.Show(func() bool { return len(rows.Get()) == 0 && creating() == "" }, func() {
				ui.Text("一致するタグがありません").Style(s.FontSize(fsMeta), s.TextColor(cMuted), s.Padding(6, 8))
			})
		})
	})
	if len(items) > 1 {
		ui.Box().Style(s.Height(1), s.Background(cLine), s.Margin(4, -12))
		ui.Text("クリックするたびに、すべてへの追加とすべてからの削除を切り替えます。").Style(s.FontSize(fsTiny), s.TextColor(cMuted), s.Padding(4, 4, 0), s.LineHeight(1.5))
	}
}
