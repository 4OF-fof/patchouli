package main

import (
	"cmp"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/4OF-fof/patchouli/sdk/kit"
)

// moveReq は移動先のフォルダを選ぶダイアログ。項目とフォルダの移動で使う。
type moveReq struct {
	lib, title string
	// at は今入っているフォルダ。ばらばらなら空
	at string
	// root はいちばん外側の行の名前
	root string
	// except は移動するフォルダ。その中も含めて移動先に出さない
	except string
	run    func(folder string)
}

// folders は移動先にできるフォルダ。except の中のフォルダは、外側がないので木をたどっても出てこない。
func (r *moveReq) folders(l *Lib) []Folder {
	all := l.Folders.Get()
	if r.except == "" {
		return all
	}
	return slices.DeleteFunc(slices.Clone(all), func(f Folder) bool { return f.ID == r.except })
}

// nameReq は名前を 1 つ入力するダイアログ。check は入力した名前の補足とボタンの文字を決める。
type nameReq struct {
	title, label, value string
	check               func(name string) nameCheck
	run                 func(name string)
}

// nameCheck の bad は、その名前では進められないか。
type nameCheck struct {
	note, ok string
	bad      bool
}

type renameReq struct{ items []*Item }

type dialogs struct {
	alertOpen  *ui.Signal[bool]
	alertTitle *ui.Signal[string]
	alertText  *ui.Signal[string]
	alertOK    *ui.Signal[string]
	alertRun   func()
	// alertCancel は確かめを取りやめたときに呼ぶ。1 度呼んだら nil に戻す
	alertCancel func()

	move   *ui.Signal[*moveReq]
	name   *ui.Signal[*nameReq]
	rename *ui.Signal[*renameReq]
	merge  *ui.Signal[*mergeReq]
	smart  *ui.Signal[*smartReq]
}

func newDialogs() *dialogs {
	return &dialogs{
		alertOpen:  ui.NewSignal(false),
		alertTitle: ui.NewSignal(""),
		alertText:  ui.NewSignal(""),
		alertOK:    ui.NewSignal(""),
		move:       ui.NewSignal[*moveReq](nil),
		name:       ui.NewSignal[*nameReq](nil),
		rename:     ui.NewSignal[*renameReq](nil),
		merge:      ui.NewSignal[*mergeReq](nil),
		smart:      ui.NewSignal[*smartReq](nil),
	}
}

var (
	dlgPanel = s.Of(s.Padding(padDialog), s.Gap(14), dialogIn)
	dlgTitle = s.Of(s.FontSize(fsTitle), s.FontWeight(s.Bold), s.TextColor(cInk))
	dlgLabel = s.Of(s.FontSize(fsMeta), s.FontWeight(s.Medium), s.TextColor(cInk2))
	dlgFoot  = s.Of(rowC, s.Gap(8), s.Justify(s.End), s.Padding(4, 0, 0))
	pickRow  = s.Of(rowC, s.Height(hSideRow), s.NoShrink(true), s.Gap(8), s.Padding(0, 8), s.Radius(rMd),
		s.FontSize(fsControl), s.TextColor(cInk2), pressFace, oneLine)
	checkBox = s.Of(s.Width(16), s.Height(16), s.Radius(rSm), center, s.NoShrink(true), s.FontSize(12),
		s.BorderWidth(1), s.BorderColor(cLineStrong), s.TextColor(cPaper), faceMotion)
	checkBoxOn = s.Of(s.Background(cAccent), s.BorderColor(cAccent))
)

// dialogsView は確かめ・移動・名前の変更・タグの統合・スマートフォルダの条件のダイアログを置く。
func (a *App) dialogsView() {
	d := a.dlg
	a.confirmDialog()
	ui.DialogFor(d.move, func(r *moveReq, panel ui.Element) { a.moveDialog(r, panel) })
	ui.DialogFor(d.name, func(r *nameReq, panel ui.Element) { a.nameDialog(r, panel) })
	ui.DialogFor(d.rename, func(r *renameReq, panel ui.Element) { a.batchRenameDialog(r.items, panel) })
	ui.DialogFor(d.merge, func(r *mergeReq, panel ui.Element) { a.mergeDialog(r, panel) })
	ui.DialogFor(d.smart, func(r *smartReq, panel ui.Element) { a.smartDialog(r, panel) })
}

func (a *App) alert(title, text, ok string, run func()) {
	d := a.dlg
	d.alertTitle.Set(title)
	d.alertText.Set(text)
	d.alertOK.Set(ok)
	d.alertRun, d.alertCancel = run, nil
	d.alertOpen.Set(true)
}

// askPurge は完全に削除する前に確かめる。ids が nil なら削除済みのすべて。
func (a *App) askPurge(lib string, items []*Item) {
	if lib == "" {
		return
	}
	title := "削除済みの項目をすべて完全に削除しますか？"
	label := "削除済みの項目"
	gone := a.order.Peek()
	var ids []string
	if items != nil {
		gone, ids = items, idsOf(items)
		label = nameOrCount(items)
		title = label + "を完全に削除しますか？"
	}
	text := "ライブラリから削除され、元に戻せません。"
	if slices.ContainsFunc(gone, isFolder) {
		text = "フォルダ内の項目もすべてライブラリから削除され、元に戻せません。"
	}
	a.alert(title, text, "完全に削除", func() { a.purge(lib, ids, label) })
}

func isFolder(it *Item) bool { return kindOf(it.Data.Peek()) == KindFolder }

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
	if len(items) == 0 {
		return
	}
	at := items[0].Data.Peek().Folder
	if slices.ContainsFunc(items, func(it *Item) bool { return it.Data.Peek().Folder != at }) {
		at = ""
	}
	a.dlg.move.Set(&moveReq{lib: items[0].Lib, title: nameOrCount(items) + "をフォルダへ移動", at: at, root: "フォルダなし",
		run: func(folder string) { a.moveItems(items, folder) }})
}

func (a *App) openRename(items []*Item) {
	items = slices.DeleteFunc(slices.Clone(items), func(it *Item) bool { return it.Trashed })
	if len(items) == 0 {
		return
	}
	if len(items) > 1 {
		a.dlg.rename.Set(&renameReq{items: items})
		return
	}
	d, note := items[0].Data.Peek(), ""
	if d.Ext != "" && !d.Note {
		note = "拡張子（." + d.Ext + "）は変わりません。"
	}
	a.dlg.name.Set(&nameReq{title: "名前を変更", label: "名前", value: d.Name,
		check: func(string) nameCheck { return nameCheck{note: note, ok: "変更"} },
		run:   func(name string) { a.renameItems(items, []string{name}) }})
}

const noTarget = "\x00"

func (a *App) moveDialog(r *moveReq, panel ui.Element) {
	lib, title := r.lib, r.title
	l := a.lib(lib)
	if l == nil {
		return
	}
	panel.Label(title).Style(dlgPanel, s.Width(440))
	query := ui.NewSignal("")
	target := ui.NewSignal(noTarget)
	close := func() { a.dlg.move.Set(nil) }
	run := func() {
		if t := target.Peek(); t != noTarget {
			close()
			r.run(t)
		}
	}
	words := func() string { return searchWords(query) }
	found := ui.NewMemoFunc(func() []Folder {
		q := words()
		if q == "" {
			return nil
		}
		var out []Folder
		for _, fr := range folderTree(r.folders(l), nil) {
			if strings.Contains(strings.ToLower(fr.F.Name), q) {
				out = append(out, fr.F)
			}
		}
		return out
	}, nil)
	tree := a.newMoveTree(l, r, target, run)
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
		}).RowHeight(hSideRow).RowStyle(moveRoom).Style(s.Height(moveListH), moveEdge)
	}, func() {
		ui.ScrollView().Style(s.Height(moveListH), moveEdge).Children(func() {
			ui.Column().Style(moveRoom).Children(func() {
				targetRow(target, targetOf{name: func() string { return r.root }, icon: icGrid, mark: noTwist}, run)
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
				return r.root + "に移動"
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

// 移動先の行の地は見出しより 8 だけ左右へ広げる
var (
	moveEdge = s.Margin(0, -padDialog, 0, -8)
	moveRoom = s.Padding(0, padDialog-8, 0, 0)
)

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

// folderIndex はフォルダを ID と親から引けるようにしたもの。kids の子は all と同じ順に並べる。
type folderIndex struct {
	kids map[string][]string
	byID map[string]Folder
}

func indexFolders(all []Folder) folderIndex {
	x := folderIndex{kids: map[string][]string{}, byID: byFolderID(all)}
	for _, f := range all {
		x.kids[f.Parent] = append(x.kids[f.Parent], f.ID)
	}
	return x
}

// outer は id のフォルダの外側のフォルダを、内側から順に返す。
func (x folderIndex) outer(id string) []string {
	var out []string
	for p := x.byID[id].Parent; p != ""; p = x.byID[p].Parent {
		out = append(out, p)
	}
	return out
}

// moveTree は移動先を選ぶフォルダの木。子のあるフォルダは行の頭の矢印で開閉する。
type moveTree struct {
	a      *App
	lib    string
	index  *ui.Memo[folderIndex]
	open   *openRows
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

func (a *App) newMoveTree(l *Lib, r *moveReq, target *ui.Signal[string], run func()) *moveTree {
	t := &moveTree{a: a, lib: l.ID, target: target, naming: ui.NewSignal(naming{}), run: run, els: map[string]ui.Element{}}
	t.index = ui.NewMemoFunc(func() folderIndex { return indexFolders(r.folders(l)) }, nil)
	t.open = a.openRows("move/"+l.ID, t.outer(r.at))
	return t
}

func (t *moveTree) outer(id string) []string { return t.index.Peek().outer(id) }

func (t *moveTree) toggle(id string) {
	t.open.toggle(id)
	// 選んでいるフォルダがたたまれて見えなくなるときは、たたんだフォルダを選び直す
	if !t.open.now.Peek()[id] && slices.Contains(t.outer(t.target.Peek()), id) {
		t.target.Set(id)
	}
}

// reveal は id のフォルダまでの親を開き、見える所まで送る。
func (t *moveTree) reveal(id string) {
	if _, ok := t.index.Peek().byID[id]; !ok {
		return
	}
	t.open.reveal(t.outer(id))
	show := func() {
		if el := t.els[id]; el.Valid() {
			anim := moveOpen
			el.ScrollIntoView(ui.ScrollIntoViewOptions{Animation: &anim, NearestContainer: true})
		}
	}
	// 開いている途中は送れる範囲がまだ短いので、開き終わるころにもう一度送る
	t.a.ctx.After(16*time.Millisecond, show)
	t.a.ctx.After(moveSoft.Spring.Duration, show)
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
			in.Label("フォルダ名").Style(inlineEdit, s.Margin(0, 0, 0, -7), s.Width(s.Fill), s.Height(24), s.FontSize(fsControl)).OnFocus(d.focus)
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
		on := func() bool { return t.open.has(id) }
		name := func() string { return t.name(id) }
		ui.Column().Style(foldIn).Children(func() {
			t.els[id] = targetRow(t.target, targetOf{
				id: id, name: name, depth: depth, icon: icFolder, title: func() { t.title(id, name) },
				mark: func() {
					ui.Show(kids, func() { twist(on, kidFolders, func() { t.toggle(id) }) }, noTwist)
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

func (a *App) nameDialog(r *nameReq, panel ui.Element) {
	panel.Label(r.title).Style(dlgPanel, s.Width(400))
	name := ui.NewSignal(r.value)
	now := ui.NewMemo(func() nameCheck {
		v := strings.TrimSpace(name.Get())
		c := r.check(v)
		c.bad = c.bad || v == ""
		return c
	})
	close := func() { a.dlg.name.Set(nil) }
	run := func() {
		if !now.Peek().bad {
			close()
			r.run(strings.TrimSpace(name.Peek()))
		}
	}
	ui.Text(r.title).Style(dlgTitle, s.LineHeight(1.5))
	in := ui.TextInput(name).OnSubmit(run)
	in.Label(r.label).Style(s.Height(hControl), s.FontSize(fsControl))
	in.SetTextSelection(0, len([]rune(name.Peek())))
	in.Focus()
	ui.Show(func() bool { return now.Get().note != "" }, func() {
		// 消えていくあいだは最後の文字のまま出す
		note := now.Peek().note
		ui.Text(func() string {
			note = cmp.Or(now.Get().note, note)
			return note
		}).Style(s.FontSize(fsMeta), s.TextColor(cMuted), s.LineHeight(1.6), foldIn)
	})
	ui.Row().Style(dlgFoot).Children(func() {
		ui.Button("キャンセル").OnClick(close)
		ui.PrimaryButton(func() string { return now.Get().ok }).Disabled(func() bool { return now.Get().bad }).OnClick(run)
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
		ui.Text("名前の形式").Style(dlgLabel)
		in := ui.TextInput(pattern).OnSubmit(run)
		in.Label("名前の形式").Style(s.Height(hControl), s.FontSize(fsControl))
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
			ui.Text("開始番号").Style(dlgLabel)
			ui.TextInput(startText).Label("開始番号").Style(s.Width(100), s.Height(hControl), s.FontSize(fsControl))
		})
		ui.Column().Style(s.Gap(6)).Children(func() {
			ui.Text("桁数").Style(dlgLabel)
			kit.Segmented(digits, "1", "2", "3").Label("桁数")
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
