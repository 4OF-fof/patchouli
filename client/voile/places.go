package main

import (
	"fmt"
	"maps"
	"slices"
	"strings"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/4OF-fof/patchouli/sdk/go/core"
)

// folderMenu はフォルダの右クリックと、フォルダを見ているときの上の帯のメニュー。見ているときは「開く」を出さない。
func (a *App) folderMenu(m *ui.Menu, l *Lib, id string) {
	f, ok := byFolderID(l.Folders.Peek())[id]
	if !ok {
		return
	}
	w := Where{Lib: l.ID, Kind: PlaceFolder, ID: id}
	here := a.where.Peek() == w
	if !here {
		m.Item("開く").OnClick(func() { a.choose(w) })
		m.Separator()
	}
	create := m.Item("サブフォルダを作成…").OnClick(func() { a.askNewFolder(l.ID, id) })
	if here {
		create.Shortcut(ui.Cmd|ui.Shift, ui.KeyN)
	}
	m.Item("名前を変更…").OnClick(func() { a.askFolderName(l, f) })
	m.Item("フォルダへ移動…").OnClick(func() { a.askFolderMove(l, f) })
	m.Item("サブフォルダに分類…").Disabled(len(l.innerFolders(id)) == 0 || !l.hasLoose(id)).OnClick(func() { a.openClassify(l, id) })
	a.pinMenuItem(m, Pin{Kind: PlaceFolder, ID: id})
	m.Separator()
	m.Item("削除").Danger().OnClick(func() { a.deleteFolder(l, f) })
}

// tagMenu はタグの右クリックと、タグを見ているときの上の帯のメニュー。
func (a *App) tagMenu(m *ui.Menu, l *Lib, tag string) {
	w := Where{Lib: l.ID, Kind: PlaceTag, ID: tag}
	if a.where.Peek() != w {
		m.Item("開く").OnClick(func() { a.choose(w) })
		m.Separator()
	}
	m.Item("名前を変更…").OnClick(func() { a.askTagName(l, tag) })
	m.Item("別のタグに統合…").OnClick(func() { a.dlg.merge.Set(&mergeReq{lib: l.ID, from: tag}) })
	a.pinMenuItem(m, Pin{Kind: PlaceTag, ID: tag})
	m.Separator()
	m.Item("削除").Danger().OnClick(func() { a.deleteTag(l, tag) })
}

// placeMenu は場所 w がフォルダ・タグ・スマートフォルダなら、そのメニューを出す。
func (a *App) placeMenu(w Where) func(m *ui.Menu) {
	return func(m *ui.Menu) {
		l := a.lib(w.Lib)
		switch {
		case l == nil:
		case w.Kind == PlaceFolder:
			a.folderMenu(m, l, w.ID)
		case w.Kind == PlaceTag:
			a.tagMenu(m, l, w.ID)
		case w.Kind == PlaceSmart:
			a.smartMenu(m, l, w.ID)
		}
	}
}

// folderPlace は新しいフォルダを作る場所。フォルダを見ていればその中、ほかはライブラリの直下。
func (a *App) folderPlace() (lib, parent string) {
	w := a.where.Peek()
	if l := a.lib(w.Lib); l == nil || !l.Loaded.Peek() {
		return "", ""
	}
	if w.Kind == PlaceFolder {
		return w.Lib, w.ID
	}
	return w.Lib, ""
}

func (a *App) newFolderHere() {
	if lib, parent := a.folderPlace(); lib != "" {
		a.askNewFolder(lib, parent)
	}
}

// folderNamed は parent の中に、except のほかに同じ名前のフォルダがあるか。大文字と小文字は区別しない。
func (l *Lib) folderNamed(parent, name, except string) bool {
	return slices.ContainsFunc(l.folders, func(f core.Folder) bool {
		return f.Parent == parent && f.ID != except && strings.EqualFold(f.Name, name)
	})
}

func (a *App) askNewFolder(lib, parent string) {
	l := a.lib(lib)
	title := "新しいフォルダを作成"
	if up := a.folderName(lib, parent); up != "" {
		title = "「" + up + "」の中に新しいフォルダを作成"
	}
	a.dlg.name.Set(&nameReq{title: title, label: "フォルダ名", value: "新しいフォルダ",
		check: func(name string) nameCheck {
			if l.folderNamed(parent, name, "") {
				return nameCheck{note: "「" + name + "」はすでに存在するため、名前の後ろに番号を付けます。", ok: "作成"}
			}
			return nameCheck{ok: "作成"}
		},
		run: func(name string) {
			a.createFolder(lib, parent, name, func(id string) {
				if id != "" {
					a.ctx.ToastAction("「"+a.folderName(lib, id)+"」を作成しました", "開く", func() {
						if a.folderName(lib, id) != "" {
							a.choose(Where{Lib: lib, Kind: PlaceFolder, ID: id})
						}
					})
				}
			})
		}})
}

func (a *App) askFolderName(l *Lib, f Folder) {
	a.dlg.name.Set(&nameReq{title: "フォルダ名を変更", label: "フォルダ名", value: f.Name,
		check: func(name string) nameCheck {
			if l.folderNamed(f.Parent, name, f.ID) {
				return nameCheck{note: "「" + name + "」はすでに存在します。", ok: "変更", bad: true}
			}
			return nameCheck{ok: "変更"}
		},
		run: func(name string) {
			if name != f.Name {
				a.renameFolder(l.ID, f.ID, name, func(bool) {})
			}
		}})
}

func (a *App) askFolderMove(l *Lib, f Folder) {
	a.dlg.move.Set(&moveReq{lib: l.ID, title: "「" + f.Name + "」をフォルダへ移動", at: f.Parent, root: "ライブラリ直下", except: f.ID,
		run: func(to string) { a.moveFolder(l, f, to) }})
}

func (a *App) moveFolder(l *Lib, f Folder, to string) {
	if to == f.Parent {
		return
	}
	dest := "ライブラリ直下"
	if n := a.folderName(l.ID, to); n != "" {
		dest = "「" + n + "」"
	}
	move := func(to string) error {
		return a.call("folders.move", withFolder(map[string]any{"library": l.ID, "id": f.ID}, to), nil)
	}
	go func() {
		err := move(to)
		a.post(func() {
			if err != nil {
				a.fail("フォルダの移動に失敗しました", err)
				return
			}
			id := a.pushUndo(l.ID, func() error { return move(f.Parent) })
			a.ctx.ToastAction("「"+f.Name+"」を"+dest+"に移動しました", "元に戻す", func() { a.undoStep(id) })
		})
	}()
}

// deleteFolder はフォルダを中の項目ごと削除済みへ移す。項目の削除と同じく確かめない。
func (a *App) deleteFolder(l *Lib, f Folder) {
	text := "「" + f.Name + "」を削除しました"
	if f.Count > 0 {
		text = "「" + f.Name + "」とフォルダ内の " + countText(f.Count) + " 件の項目を削除しました"
	}
	go func() {
		err := a.call("folders.delete", map[string]any{"library": l.ID, "id": f.ID, "contents": "delete"}, nil)
		a.post(func() {
			if err != nil {
				a.fail("フォルダの削除に失敗しました", err)
				return
			}
			id := a.pushUndo(l.ID, func() error {
				return a.call("trash.restore", map[string]any{"library": l.ID, "ids": []string{f.ID}}, nil)
			})
			a.ctx.ToastAction(text, "元に戻す", func() { a.undoStep(id) })
		})
	}()
}

// leaveGone は見ているフォルダがなくなっていたら、残っている外側のフォルダか、すべてのフォルダのページへ移る。was は変わる前のフォルダ。
// 見ているスマートフォルダがなくなっていたら「すべて」へ移る。
func (a *App) leaveGone(l *Lib, was []core.Folder) {
	w := a.where.Peek()
	if w.Lib == l.ID && w.Kind == PlaceSmart && smartIndex(l.Smarts.Peek(), w.ID) < 0 {
		a.choose(Where{Lib: l.ID, Kind: PlaceAll})
		return
	}
	if w.Lib != l.ID || w.Kind != PlaceFolder {
		return
	}
	left := func(id string) bool {
		return slices.ContainsFunc(l.folders, func(f core.Folder) bool { return f.ID == id })
	}
	if left(w.ID) {
		return
	}
	up := make(map[string]string, len(was))
	for _, f := range was {
		up[f.ID] = f.Parent
	}
	id := up[w.ID]
	for id != "" && !left(id) {
		id = up[id]
	}
	if id == "" {
		a.choose(Where{Lib: l.ID, Kind: PlaceFolders})
		return
	}
	a.choose(Where{Lib: l.ID, Kind: PlaceFolder, ID: id})
}

// inTag は t が tag か、そのサブタグか。
func inTag(tag, t string) bool { return t == tag || strings.HasPrefix(t, tag+"/") }

// retag は from を to に付け替えたときの t の名前。from かそのサブタグのときだけ変わり、to が空なら空になる。
func retag(from, to, t string) string {
	switch {
	case !inTag(from, t):
		return t
	case to == "":
		return ""
	}
	return to + t[len(from):]
}

// retagged は tags を付け替え、空になったタグと重なったタグを除く。
func retagged(tags []string, from, to string) []string {
	var out []string
	for _, t := range tags {
		if t = retag(from, to, t); t != "" && !slices.Contains(out, t) {
			out = append(out, t)
		}
	}
	return out
}

// tagTaken は from を to に変えると、from の外にすでにあるタグと重なるか。
func (l *Lib) tagTaken(from, to string) bool {
	for t := range l.tagN {
		if n := retag(from, to, t); n != t && l.tagN[n] > 0 && !inTag(from, n) {
			return true
		}
	}
	return false
}

// cleanTag は入力をタグの名前にする。先頭の # と、階層の区切りの余りを取り除く。
func cleanTag(v string) string {
	var out []string
	for _, p := range strings.Split(strings.TrimLeft(strings.TrimSpace(v), "#"), "/") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return strings.Join(out, "/")
}

func (a *App) askTagName(l *Lib, tag string) {
	a.dlg.name.Set(&nameReq{title: "タグ名を変更", label: "タグ名", value: tag,
		check: func(v string) nameCheck {
			to := cleanTag(v)
			if to == "" {
				return nameCheck{ok: "変更", bad: true}
			}
			if l.tagTaken(tag, to) {
				return nameCheck{note: fmt.Sprintf("「%s」はすでに存在します。「%s」が付いた %s 件を「%s」に統合します。", to, tag, countText(l.tagN[tag]), to), ok: "統合"}
			}
			return nameCheck{ok: "変更"}
		},
		run: func(v string) { a.retag(l, tag, cleanTag(v)) }})
}

func (a *App) deleteTag(l *Lib, tag string) { a.retag(l, tag, "") }

// tagChange は付いているタグが同じように変わる項目。
type tagChange struct{ ids, add, remove []string }

// tagChanges は from とそのサブタグを to に付け替えると変わる項目と、項目ごとに増えるタグと減るタグ。
func (l *Lib) tagChanges(from, to string) []*tagChange {
	by := map[string]*tagChange{}
	for id, it := range l.items {
		old := it.Data.Peek().Tags
		now := retagged(old, from, to)
		if slices.Equal(old, now) {
			continue
		}
		less := func(list, other []string) []string {
			return slices.DeleteFunc(slices.Clone(list), func(t string) bool { return slices.Contains(other, t) })
		}
		add, remove := less(now, old), less(old, now)
		key := strings.Join(add, "\x00") + "\x01" + strings.Join(remove, "\x00")
		if by[key] == nil {
			by[key] = &tagChange{add: add, remove: remove}
		}
		by[key].ids = append(by[key].ids, id)
	}
	return slices.Collect(maps.Values(by))
}

// retag は from とそのサブタグの名前を、付いているすべての項目で to に変える。to がすでにあれば統合になり、空なら削除になる。
// ピン留め・最近使用したタグ・スマートフォルダの条件も合わせ、見ているタグなら変えた先へ移る。元に戻すときは、変わった項目だけを変わる前のタグに戻す。
func (a *App) retag(l *Lib, from, to string) {
	if from == to {
		return
	}
	changes, merged, n := l.tagChanges(from, to), to != "" && l.tagTaken(from, to), l.tagN[from]
	var gone []string
	for _, c := range changes {
		for _, t := range c.remove {
			if !slices.Contains(gone, t) {
				gone = append(gone, t)
			}
		}
	}
	if len(changes) == 0 {
		return
	}
	go func() {
		var err error
		if to == "" {
			var ids []string
			for _, c := range changes {
				ids = append(ids, c.ids...)
			}
			err = a.call("items.update", map[string]any{"library": l.ID, "ids": ids, "removeTags": gone}, nil)
		} else {
			err = a.call("tags.rename", map[string]any{"library": l.ID, "from": from, "to": to}, nil)
		}
		a.post(func() {
			if err != nil {
				a.fail("タグの変更に失敗しました", err)
				return
			}
			back := a.followTag(l, from, to)
			id := a.pushUndo(l.ID, func() error {
				for _, c := range changes {
					if err := a.call("items.update", map[string]any{"library": l.ID, "ids": c.ids, "addTags": c.remove, "removeTags": c.add}, nil); err != nil {
						return err
					}
				}
				a.post(back)
				return nil
			})
			undo := func() { a.undoStep(id) }
			switch {
			case to == "":
				a.ctx.ToastAction(fmt.Sprintf("「%s」を %s 件の項目から削除しました", from, countText(n)), "元に戻す", undo)
			case merged:
				a.ctx.ToastAction(fmt.Sprintf("「%s」が付いた %s 件を「%s」に統合しました", from, countText(n), to), "元に戻す", undo)
			}
		})
	}()
}

// followTag は Voile が覚えているタグの名前と、見ている場所を付け替える。返す関数は、そのあと変わっていないものを元に戻す。
func (a *App) followTag(l *Lib, from, to string) (back func()) {
	pins := a.state.Pins[l.ID]
	var newPins []Pin
	for _, p := range pins {
		if p.Kind == PlaceTag {
			p.ID = retag(from, to, p.ID)
		}
		if p.ID != "" && !slices.Contains(newPins, p) {
			newPins = append(newPins, p)
		}
	}
	a.setPinsOf(l.ID, newPins)
	used := a.recents.Peek()[l.ID]
	newUsed := retagged(used, from, to)
	a.setRecents(l.ID, newUsed)
	smartsBack := a.followSmarts(l, from, to)

	at := a.where.Peek()
	moved := at
	if at.Lib == l.ID && at.Kind == PlaceTag && inTag(from, at.ID) {
		moved.ID = retag(from, to, at.ID)
		if moved.ID == "" {
			moved.Kind = PlaceTags
		}
		a.choose(moved)
	}
	return func() {
		if slices.Equal(a.state.Pins[l.ID], newPins) {
			a.setPinsOf(l.ID, pins)
		}
		if slices.Equal(a.recents.Peek()[l.ID], newUsed) {
			a.setRecents(l.ID, used)
		}
		smartsBack()
		if moved != at && a.where.Peek() == moved {
			a.choose(at)
		}
	}
}

// mergeReq は from を統合する先のタグを選ぶダイアログ。
type mergeReq struct{ lib, from string }

func (a *App) mergeDialog(r *mergeReq, panel ui.Element) {
	l := a.lib(r.lib)
	if l == nil {
		return
	}
	title := "「" + r.from + "」を別のタグに統合"
	panel.Label(title).Style(dlgPanel, s.Width(440))
	query, into := ui.NewSignal(""), ui.NewSignal("")
	close := func() { a.dlg.merge.Set(nil) }
	run := func() {
		if to := into.Peek(); to != "" {
			close()
			a.retag(l, r.from, to)
		}
	}
	first := maps.Clone(l.tagN)
	tree := ui.NewMemoFunc(func() pickTree {
		return tagPicks(first, l.tagCounts(), func(t string) bool { return inTag(r.from, t) })
	}, nil)
	outer, _ := splitTag(r.from)
	v := treeView{open: a.openRows("merge/"+l.ID, tagPaths([]string{outer})), kids: kidTags, one: into.Get, pick: into.Set}
	v.rows = treeRows(tree, v.open, query)
	v.note = func(t string) string { return numberText(tree.Get().at[t].n) }

	ui.Text(title).Style(dlgTitle)
	ui.SearchField(query).Placeholder("タグを検索").OnSubmit(run).Label("タグを検索").Style(s.Height(hControl), s.FontSize(fsControl)).Focus()
	ui.Box().Style(s.Height(moveListH), moveEdge).Children(func() {
		ui.Show(func() bool { return len(v.rows.Get()) == 0 }, func() {
			ui.Text(func() string {
				if searchWords(query) != "" {
					return "一致するタグがありません"
				}
				return "ほかのタグはありません"
			}).Style(s.FontSize(fsMeta), s.TextColor(cMuted), s.Padding(6, 8))
		}, func() {
			v.list(padDialog - 8).Style(fill)
		})
	})
	ui.Row().Style(dlgFoot).Children(func() {
		ui.Button("キャンセル").OnClick(close)
		ui.PrimaryButton(func() string {
			if t := into.Get(); t != "" {
				return "「" + shorten(t, 24) + "」に統合"
			}
			return "統合"
		}).Disabled(func() bool { return into.Get() == "" }).OnClick(run).Style(s.NoShrink(true), oneLine)
	})
}
