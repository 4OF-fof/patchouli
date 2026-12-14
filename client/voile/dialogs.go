package main

import (
	"fmt"
	"slices"
	"strconv"
	"strings"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/4OF-fof/patchouli/sdk/go/core"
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
}

func newDialogs() dialogs {
	return dialogs{
		alertOpen:  ui.NewSignal(false),
		alertTitle: ui.NewSignal(""),
		alertText:  ui.NewSignal(""),
		alertOK:    ui.NewSignal(""),
		move:       ui.NewSignal[*moveReq](nil),
		rename:     ui.NewSignal[*renameReq](nil),
	}
}

var (
	dlgPanel = s.Of(s.Padding(20), s.Gap(14))
	dlgTitle = s.Of(s.FontSize(fsTitle), s.FontWeight(s.Bold), s.TextColor(cInk))
	dlgLabel = s.Of(s.FontSize(fsMeta), s.FontWeight(s.Medium), s.TextColor(cInk2))
	dlgFoot  = s.Of(rowC, s.Gap(8), s.Justify(s.End), s.Padding(4, 0, 0))
	pickRow  = s.Of(rowC, s.Height(hSideRow), s.NoShrink(true), s.Gap(8), s.Padding(0, 8), s.Radius(rMd),
		s.FontSize(fsControl), s.TextColor(cInk2), s.Cursor(s.CursorPointer), oneLine,
		s.Hover(s.Background(cHover), s.TextColor(cInk)))
	checkBox = s.Of(s.Width(16), s.Height(16), s.Radius(rSm), center, s.NoShrink(true), s.FontSize(12),
		s.BorderWidth(1), s.BorderColor(cLineStrong), s.TextColor(cPaper))
	checkBoxOn = s.Of(s.Background(cAccent), s.BorderColor(cAccent))
)

// dialogsView は確かめ・移動・名前の変更のダイアログを置く。
func (a *App) dialogsView() {
	d := a.dlg
	ui.DynamicOn(d.alertOK.Get, func(ok string) {
		ui.AlertDialog(d.alertOpen, d.alertTitle.Get, d.alertText.Get,
			ui.AlertButton{Label: "キャンセル"},
			ui.AlertButton{Label: ok, Destructive: true, OnClick: func() {
				if a.dlg.alertRun != nil {
					a.dlg.alertRun()
				}
			}})
	})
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
	making := ui.NewSignal(false)
	newName := ui.NewSignal("")
	close := func() { a.dlg.move.Set(nil) }
	run := func() {
		if t := target.Peek(); t != noTarget {
			close()
			a.moveItems(r.items, t)
		}
	}
	rows := ui.NewMemoFunc(func() []folderRow {
		q := strings.ToLower(strings.TrimSpace(query.Get()))
		var out []folderRow
		for _, fr := range folderTree(l.Folders.Get(), nil) {
			if q == "" || strings.Contains(strings.ToLower(fr.F.Name), q) {
				if q != "" {
					fr.Depth = 0
				}
				out = append(out, fr)
			}
		}
		return out
	}, nil)

	ui.Text(title).Style(dlgTitle)
	ui.SearchField(query).Placeholder("フォルダを検索").Label("フォルダを検索").Style(s.Height(hControl), s.FontSize(fsControl)).Focus()
	ui.ScrollView().Style(s.Height(300), s.Margin(0, -8)).Children(func() {
		ui.Column().Style(s.Padding(0, 8)).Children(func() {
			ui.Show(func() bool { return query.Get() == "" }, func() {
				a.targetRow(target, "", "フォルダなし", 0, icGrid, run)
			})
			ui.For(rows.Get, func(fr folderRow) string { return fr.F.ID }, func(fr folderRow) {
				a.targetRow(target, fr.F.ID, fr.F.Name, fr.Depth, icFolder, run)
			})
		})
	})
	ui.Show(making, func() {
		create := func() {
			parent := target.Peek()
			if parent == noTarget {
				parent = ""
			}
			a.createFolder(lib, parent, newName.Peek(), func(f core.Folder) {
				target.Set(f.ID)
				making.Set(false)
				newName.Set("")
			})
		}
		ui.Row().Style(rowC, s.Gap(8)).Children(func() {
			ui.TextInput(newName).Placeholder("新しいフォルダの名前").OnSubmit(create).Label("新しいフォルダの名前").
				Style(s.Grow(1), s.Height(hControl), s.FontSize(fsControl)).Focus()
			ui.Button("作成").OnClick(create)
		})
	})
	ui.Row().Style(dlgFoot).Children(func() {
		ui.Row().Style(rowC, s.Gap(4), s.Height(hControl), s.Padding(0, 8), s.Radius(rMd), s.FontSize(fsControl), s.TextColor(cInk2),
			s.Cursor(s.CursorPointer), s.Hover(s.Background(cHover))).OnClick(func() { making.Set(!making.Peek()) }).Children(func() {
			ui.Icon(icPlus).Style(s.FontSize(13))
			ui.Text("新しいフォルダ…")
		})
		ui.Spacer()
		ui.Button("キャンセル").OnClick(close)
		ui.PrimaryButton(func() string {
			t := target.Get()
			switch t {
			case noTarget:
				return "移動"
			case "":
				return "フォルダなしに移動"
			}
			return "「" + a.folderName(lib, t) + "」に移動"
		}).Disabled(func() bool { return target.Get() == noTarget }).OnClick(run)
	})
}

func (a *App) targetRow(target *ui.Signal[string], id, name string, depth int, icon *ui.SVG, run func()) {
	on := func() bool { return target.Get() == id }
	ui.Row().Style(pickRow, s.Padding(0, 8, 0, float32(8+depth*14)), s.When(on, sideRowOn)).Label(name).
		OnPointer(func(ev ui.PointerEvent) {
			if ev.Kind == ui.PointerPress && ev.Button == 0 {
				target.Set(id)
				if ev.Clicks >= 2 {
					run()
				}
			}
		}).OnClick(func() {}).Children(func() {
		color := cFolder
		if id == "" {
			color = cMuted
		}
		ui.Icon(icon).Style(sideIcon, s.TextColor(color))
		ui.Text(name).Style(s.Grow(1), oneLine)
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
				ui.Row().Style(tagChip, s.Cursor(s.CursorPointer), s.Hover(s.Background(cHover))).OnClick(func() {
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
				ui.Row().Style(pickRow).OnClick(submit).Children(func() {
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
					ui.Box().Style(checkBox, s.When(func() bool { return have() > 0 }, checkBoxOn)).Children(func() {
						ui.DynamicOn(have, func(n int) {
							switch {
							case n == len(items):
								ui.Icon(icCheck)
							case n > 0:
								ui.Icon(icMinus)
							}
						})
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
