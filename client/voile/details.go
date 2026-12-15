package main

import (
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/4OF-fof/patchouli/sdk/go/core"
)

// known は items.details の答え。ファイルの更新日時が変わった項目は聞き直す。Size が負なら読めなかった項目
type known struct {
	mtime float64
	core.Details
}

func (l *Lib) detailsOf(it *Item) (core.Details, bool) {
	k, ok := l.known[it.ID]
	return k.Details, ok && k.mtime == it.Data.Peek().Mtime
}

func (l *Lib) knownChanged() { l.Known.Set(l.Known.Peek() + 1) }

// askDetails は items の大きさと詳細の行を、wait だけ待ってからコアに聞く。返す関数で止める。
// コアは 1 つの接続の問い合わせを順に答えるので、ほかの操作を待たせないように 1 回が短く済む数に区切る。
func (a *App) askDetails(l *Lib, items []*Item, wait time.Duration) (stop func()) {
	if len(items) == 0 {
		return func() {}
	}
	ids := idsOf(items)
	mtimes := make([]float64, len(items))
	for i, it := range items {
		mtimes[i] = it.Data.Peek().Mtime
	}
	var halt atomic.Bool
	go func() {
		time.Sleep(wait)
		for n := 20; len(ids) > 0 && !halt.Load(); {
			n = min(n, len(ids))
			at := time.Now()
			var out []core.Details
			err := a.call("items.details", map[string]any{"library": l.ID, "ids": ids[:n]}, &out)
			switch {
			case errors.Is(err, core.ErrLost):
				return
			case err != nil && n > 1:
				n /= 2
				continue
			case err != nil || len(out) != n:
				out = make([]core.Details, n)
				for i := range out {
					out[i].Size = -1
				}
			}
			part, times, last := ids[:n], mtimes[:n], n == len(ids)
			a.post(func() {
				if !l.Loaded.Peek() {
					return
				}
				for i, id := range part {
					l.known[id] = known{times[i], out[i]}
				}
				if last {
					l.knownChanged()
				}
			})
			ids, mtimes = ids[n:], mtimes[n:]
			n = max(1, min(200, int(float64(n)*float64(25*time.Millisecond)/float64(time.Since(at)+1))))
		}
	}()
	return func() { halt.Store(true) }
}

var (
	sectionBox  = s.Of(s.Margin(8, 0, 0), s.Padding(6, 0, 10), s.BorderWidth(1, 0, 0, 0), s.BorderColor(cLineStrong))
	sectionHead = s.Of(rowC, s.Height(28), s.NoShrink(true), s.Gap(4), s.FontSize(fsTiny), s.FontWeight(s.Bold), s.LetterSpacing(0.4),
		s.TextColor(cMuted), pressPart)
	sectionMark = s.Of(center, s.FontSize(12), ui.Animate(&ui.Transition{Animation: springLift, Pose: true}))

	factBox   = s.Of(s.Direction(s.Horizontal), s.Align(s.Start), s.NoShrink(true), s.Gap(8), s.MinHeight(26), s.Padding(2, 0))
	factLabel = s.Of(s.Width(76), s.NoShrink(true), s.FontSize(fsMeta), s.TextColor(cMuted), s.LineHeight(22.0/fsMeta))
	factText  = s.Of(s.FontSize(fsControl), s.TextColor(cInk), s.LineHeight(22.0/fsControl))
	factChips = s.Of(s.Direction(s.Horizontal), s.Align(s.Center), s.Wrap(true), s.Gap(6))
	factLink  = s.Of(s.Direction(s.Horizontal), s.Gap(6), s.FontSize(fsControl), s.LineHeight(22.0/fsControl), s.TextColor(cAccentInk), pressPart)

	nameText  = s.Of(s.FontSize(fsName), s.FontWeight(s.Bold), s.TextColor(cInk), s.LineHeight(1.35))
	memoText  = s.Of(s.FontSize(fsControl), s.TextColor(cInk), s.LineHeight(1.6))
	aliasChip = s.Of(tagChip, s.Background(s.Transparent), s.BorderColor(cLineStrong), s.TextColor(cInk2))
	chipX     = s.Of(s.Width(16), s.Height(16), s.Radius(8), center, s.Opacity(0.6), pressPart, s.Hover(s.Opacity(1)))
	// folderPress は押すと移動先を選び直せるフォルダの札
	folderPress = s.Of(s.Cursor(s.CursorPointer), s.Hover(s.BorderColor(cFolder), s.TextColor(cInk)), s.Pressed(s.Scale(0.96)))
	addChip     = s.Of(rowC, s.Height(24), s.Gap(3), s.Padding(0, 8), s.Radius(rSm), s.FontSize(fsMeta), s.TextColor(cMuted),
		s.NoShrink(true), s.BorderWidth(1), s.BorderColor(cLineStrong), pressFace, popIn)
)

// sheet は右の列の、見本の下で縦に送る中身。
func sheet(body func()) {
	ui.ScrollView().Style(s.Grow(1), s.MinHeight(0)).Children(func() {
		ui.Column().Style(s.Padding(14, 16, 24)).Children(body)
	})
}

// section は折りたためる節。畳んだ節は題名ごとに覚え、ほかの項目でも畳んでおく。
func (a *App) section(title string, body func()) {
	open := a.folds[title]
	if open == nil {
		open = ui.NewSignal(!slices.Contains(a.state.Folded, title))
		a.folds[title] = open
	}
	made := open.Peek()
	ui.Watch(open.Get, func(v, _ bool) {
		if slices.Contains(a.state.Folded, title) != v {
			return
		}
		if v {
			a.state.Folded = slices.DeleteFunc(slices.Clone(a.state.Folded), func(t string) bool { return t == title })
		} else {
			a.state.Folded = append(slices.Clone(a.state.Folded), title)
		}
		a.persist()
	})
	ui.Column().Style(sectionBox).Children(func() {
		part := ui.CollapsibleBase(open)
		part.Trigger.Style(sectionHead).Label(title).Children(func() {
			ui.Box().Style(sectionMark, s.When(open.Get, s.Rotate(90))).Children(func() { ui.Icon(icChevR) })
			ui.Text(title)
		})
		part.Panel(func(panel ui.Element) {
			panel.Style(foldIn)
			if made {
				// 項目を選び直すたびに節が開く動きをしないようにする
				panel.Style(s.Enter())
				made = false
			}
			body()
		})
	})
}

// fact は表の 1 行。左に項目名、右に値を置く。
func fact(label string, value func()) {
	ui.Row().Style(factBox).Children(func() {
		ui.Text(label).Style(factLabel)
		ui.Column().Style(s.Grow(1), s.MinWidth(0)).Children(value)
	})
}

// textFact は値が文字の行。値が空なら行ごと隠す。
func textFact(label string, value func() string) {
	sharedFact(label, func() shared { return shared{value: value()} })
}

func sharedFact(label string, value func() shared) {
	v := ui.NewMemo(value)
	ui.Show(func() bool { return v.Get() != shared{} }, func() {
		fact(label, func() {
			ui.Text(func() string { return v.Get().text() }).
				Style(factText, s.When(func() bool { return v.Get().mixed }, s.TextColor(cFaint)))
		})
	})
}

// details は 1 件の詳細。「基本」「ファイル」と種類ごとの節を並べる。
func (a *App) details(id string) {
	it := a.item(id)
	if it == nil {
		return
	}
	l := a.lib(it.Lib)
	if l == nil {
		return
	}
	data := it.Data.Get
	sheet(func() {
		if it.Trashed {
			ui.Text(it.Data.Peek().Name).Style(nameText, s.Padding(0, 0, 4))
			a.section("ファイル", func() {
				textFact("形式", func() string { return formatLabel(data()) })
				textFact("元の場所", func() string { return a.trashPlace(it) })
				textFact("削除日時", func() string { return stampText(it.TrashAt) })
			})
			return
		}
		ui.Watch(func() float64 { return data().Mtime }, func(_, _ float64) {
			// ショートカットのページの情報は、開くたびにコアが取り直す
			if d, ok := l.detailsOf(it); !ok || d.Size < 0 || isShortcut(it.Data.Peek()) {
				ui.OnCleanup(a.askDetails(l, []*Item{it}, 60*time.Millisecond))
			}
		})
		known := func() core.Details {
			l.Known.Get()
			return l.known[it.ID].Details
		}
		ui.Column().Style(s.Padding(0, 0, 4)).Children(func() {
			a.inline(inlineText{
				label: "名前", must: true, look: nameText,
				value: func() string { return data().Name },
				save:  func(v string) { a.renameItems([]*Item{it}, []string{v}) },
			})
		})
		a.section("基本", func() {
			one := []*Item{it}
			a.tagFact(func() []*Item { return one }, func() []tally {
				var out []tally
				for _, t := range data().Tags {
					out = append(out, tally{t, 1})
				}
				return out
			})
			a.suggestions(it)
			a.folderFact(l, func() []*Item { return one }, func() []string { return []string{data().Folder} })
			if it.Data.Peek().Note {
				a.aliasFact(it)
			} else {
				fact("メモ", func() {
					a.inline(inlineText{
						label: "メモ", empty: "メモを追加", lines: true, look: memoText,
						value: func() string { return data().Memo },
						save:  func(v string) { a.setMemo(it, v) },
					})
				})
			}
			a.urlFact(it)
		})
		a.section("ファイル", func() {
			textFact("形式", func() string { return formatLabel(data()) })
			textFact("解像度", func() string {
				if v := dimsText(data()); v != "" {
					return v
				}
				return rowOf(known().Rows, "解像度")
			})
			fact("サイズ", func() {
				ui.Text(func() string {
					d := known()
					if d.ID == "" && d.Size == 0 {
						return ""
					}
					return sizeText(d.Size)
				}).Style(factText)
			})
			textFact("更新日時", func() string { return timeText(mtimeOf(data())) })
			textFact("追加日時", func() string { return stampText(data().Added) })
			a.placeFact(l, it)
		})
		if it.Data.Peek().Note {
			a.linkSection(l, it)
			return
		}
		rows := ui.NewMemoFunc(func() []core.Row { return kindRows(known().Rows) }, slices.Equal)
		ui.Show(func() bool { return len(rows.Get()) > 0 }, func() {
			a.section(rowsTitle(it.Data.Peek()), func() {
				ui.For(rows.Get, func(r core.Row) string { return r.Label }, func(r core.Row) {
					textFact(r.Label, func() string { return r.Value })
				})
			})
		})
	})
}

type tally struct {
	name string
	n    int
}

// partTags は、一部の項目だけに付いたタグを並べる数。超えた分はタグのパネルで見る
const partTags = 12

// tagFact はタグの行。すべての項目に付いたタグは × で外し、一部だけのタグは件数を添えて、押すとすべてに付ける。
func (a *App) tagFact(items func() []*Item, tags func() []tally) {
	type mark struct {
		tag string
		all bool
	}
	list := ui.NewMemoFunc(tags, slices.Equal)
	rest := func() int {
		n := 0
		for _, t := range list.Get() {
			if t.n < len(items()) {
				n++
			}
		}
		return max(0, n-partTags)
	}
	marks := func() []mark {
		var out, part []mark
		for _, t := range list.Get() {
			if t.n >= len(items()) {
				out = append(out, mark{t.name, true})
			} else if len(part) < partTags {
				part = append(part, mark{t.name, false})
			}
		}
		return append(out, part...)
	}
	fact("タグ", func() {
		ui.Row().Style(factChips).Children(func() {
			var add ui.Element
			panel := func() { a.openTagsAt(tagAnchor{add, ui.SideTop}, items()) }
			ui.For(marks, func(m mark) mark { return m }, func(m mark) {
				if m.all {
					ui.Row().Style(tagChip, popIn, s.Gap(2), s.Padding(0, 4, 0, 8)).Children(func() {
						ui.Text(m.tag)
						ui.Box().Style(chipX).Label("「" + m.tag + "」を削除").OnClick(func() { a.setTag(items(), m.tag, false) }).
							Children(func() { ui.Icon(icClose).Style(s.FontSize(10)) })
					})
					return
				}
				ui.Row().Style(suggestChip, s.BorderStyle(s.Solid), s.BorderColor(cLineStrong)).
					Tooltip(func() string { return fmt.Sprintf("クリックで %s 件すべてに追加", countText(len(items()))) }).
					OnClick(func() { a.setTag(items(), m.tag, true) }).Children(func() {
					ui.Text(m.tag)
					ui.Text(func() string {
						i := slices.IndexFunc(list.Get(), func(t tally) bool { return t.name == m.tag })
						if i < 0 {
							return ""
						}
						return fmt.Sprintf("%s / %s", countText(list.Get()[i].n), countText(len(items())))
					}).Style(s.FontSize(fsTiny), s.TextColor(cMuted))
				})
			})
			ui.Show(func() bool { return rest() > 0 }, func() {
				ui.Row().Style(addChip).OnClick(func() { panel() }).Children(func() {
					ui.Text(func() string { return fmt.Sprintf("ほか %s 個", countText(rest())) })
				})
			})
			add = ui.Row().Style(addChip).Label("タグを追加").Tooltip("タグを追加（T）").OnClick(func() { panel() }).Children(func() {
				ui.Icon(icPlus).Style(s.FontSize(11))
				ui.Text("タグ")
			})
		})
	})
}

// suggestions は推奨タグ。タグの行の値の列にそろえて下に出す。
func (a *App) suggestions(it *Item) {
	found := ui.NewSignalFunc[[]string](nil, slices.Equal)
	ui.Watch(suggestionsChanged.Get, func(_, _ int) {
		lib, id := it.Lib, it.ID
		ui.OnCleanup(a.ctx.After(60*time.Millisecond, func() {
			go func() {
				var out map[string][]string
				if a.call("tags.suggest", map[string]any{"library": lib, "ids": []string{id}}, &out) == nil {
					a.post(func() { found.Set(out[id]) })
				}
			}()
		}))
	})
	left := ui.NewMemoFunc(func() []string {
		tags := it.Data.Get().Tags
		return slices.DeleteFunc(slices.Clone(found.Get()), func(t string) bool { return slices.Contains(tags, t) })
	}, slices.Equal)
	ui.Show(func() bool { return len(left.Get()) > 0 }, func() {
		ui.Column().Style(foldIn, s.Padding(0, 0, 4, 84)).Children(func() {
			ui.Row().Style(rowC, s.Gap(4), s.Padding(6, 0), s.FontSize(fsTiny), s.TextColor(cMuted)).Children(func() {
				ui.Icon(icSpark).Style(s.FontSize(12), s.TextColor(cAccentInk))
				ui.Text("推奨タグ")
			})
			ui.Row().Style(factChips).Children(func() {
				ui.For(left.Get, func(t string) string { return t }, func(t string) {
					ui.Row().Style(suggestChip).Tooltip("クリックでタグを追加").OnClick(func() { a.setTag([]*Item{it}, t, true) }).Children(func() {
						ui.Icon(icPlus).Style(s.FontSize(11))
						ui.Text(t)
					})
				})
			})
		})
	})
}

// folderFact はフォルダの行。folders は入っているフォルダの ID で、空の文字はフォルダなし。
func (a *App) folderFact(l *Lib, items func() []*Item, folders func() []string) {
	const most = 6
	type place struct{ name, path string }
	list := ui.NewMemoFunc(func() []place {
		at := map[string]Folder{}
		for _, f := range l.Folders.Get() {
			at[f.ID] = f
		}
		var out, none []place
		for _, id := range folders() {
			if f, ok := at[id]; ok {
				out = append(out, place{f.Name, strings.Join(f.Path, " › ")})
			} else {
				none = []place{{}}
			}
		}
		return append(out, none...)
	}, slices.Equal)
	bare := func() bool { p := list.Get(); return len(p) == 1 && p[0] == place{} }
	move := func() { a.openMove(items()) }
	fact("フォルダ", func() {
		ui.Row().Style(factChips).Children(func() {
			ui.For(func() []place {
				if bare() {
					return nil
				}
				p := list.Get()
				return p[:min(len(p), most)]
			}, func(p place) string { return p.path }, func(p place) {
				if p.name == "" {
					ui.Row().Style(suggestChip, s.BorderStyle(s.Solid), s.BorderColor(cLineStrong)).Tooltip("フォルダへ移動（M）").OnClick(move).
						Children(func() { ui.Text("フォルダなし") })
					return
				}
				tip := "フォルダへ移動（M）"
				if p.path != p.name {
					tip = p.path + "\n" + tip
				}
				ui.Row().Style(folderChip, folderPress, popIn, s.MaxWidth(s.Percent(100)), s.Shrink(1), s.MinWidth(0)).
					Label("フォルダ「" + p.name + "」を変更").Tooltip(tip).OnClick(move).Children(func() {
					ui.Icon(icFolder).Style(s.FontSize(12), s.NoShrink(true))
					ui.Text(p.name).Style(s.MinWidth(0), oneLine)
				})
			})
			ui.Show(func() bool { return len(list.Get()) > most }, func() {
				ui.Row().Style(addChip).OnClick(move).Children(func() {
					ui.Text(func() string { return fmt.Sprintf("ほか %s 個", countText(len(list.Get())-most)) })
				})
			})
			ui.Show(bare, func() {
				ui.Row().Style(addChip).Label("フォルダへ移動").Tooltip("フォルダへ移動（M）").OnClick(move).Children(func() {
					ui.Icon(icPlus).Style(s.FontSize(11))
					ui.Text("フォルダ")
				})
			})
		})
	})
}

// aliasFact はノートの別名の行。
func (a *App) aliasFact(it *Item) {
	adding := ui.NewSignal(false)
	fact("別名", func() {
		ui.Row().Style(factChips).Children(func() {
			ui.For(func() []string { return it.Data.Get().Aliases }, func(t string) string { return t }, func(t string) {
				ui.Row().Style(aliasChip, popIn, s.Gap(2), s.Padding(0, 4, 0, 8)).Children(func() {
					ui.Text(t)
					ui.Box().Style(chipX).Label("「" + t + "」を削除").OnClick(func() { a.setAlias(it, t, false) }).
						Children(func() { ui.Icon(icClose).Style(s.FontSize(10)) })
				})
			})
			ui.Show(adding, func() {
				draft := ui.NewSignal("")
				keep := func() {
					a.setAlias(it, draft.Peek(), true)
					draft.Set("")
				}
				in := ui.TextInput(draft).OnSubmit(keep).OnTextKey(func(k ui.TextKey) bool {
					if k.Key != ui.KeyEscape {
						return false
					}
					draft.Set("")
					adding.Set(false)
					a.ctx.After(16*time.Millisecond, a.refocus)
					return true
				})
				in.Placeholder("別名").Label("別名を追加").Style(s.Width(120), s.Height(24), s.MinHeight(0), s.Padding(0, 8), s.Radius(rSm), s.FontSize(fsMeta)).
					OnFocus(func(on bool) {
						if !on {
							keep()
							adding.Set(false)
						}
					})
				in.Focus()
			}, func() {
				ui.Row().Style(addChip).Label("別名を追加").OnClick(func() { adding.Set(true) }).Children(func() {
					ui.Icon(icPlus).Style(s.FontSize(11))
					ui.Text("別名")
				})
			})
		})
	})
}

func (a *App) urlFact(it *Item) {
	link := func() string { return it.Data.Get().URL }
	fact("URL", func() {
		ui.Row().Style(s.Align(s.Start), s.Gap(6)).Children(func() {
			ui.Column().Style(s.Grow(1), s.MinWidth(0)).Children(func() {
				a.inline(inlineText{
					label: "URL", empty: "URL を追加", must: isShortcut(it.Data.Peek()), look: s.Of(factText, s.MaxLines(2)),
					value: link,
					save:  func(v string) { a.setURL(it, v) },
				})
			})
			ui.Show(func() bool { return canOpen(link()) }, func() {
				ui.Box().Style(center, s.Width(22), s.Height(22), s.NoShrink(true), s.Radius(rSm), s.TextColor(cMuted), pressFace, popIn).
					Label("URL を開く").Tooltip("ブラウザで開く").OnClick(func() { _ = mygo.Shell.OpenExternal(it.Data.Peek().URL) }).
					Children(func() { ui.Icon(icExternal).Style(s.FontSize(13)) })
			})
		})
	})
}

func canOpen(url string) bool {
	return strings.HasPrefix(url, "https://") || strings.HasPrefix(url, "http://")
}

// placeFact はライブラリの中での置き場所。押すとファイルの場所を開く。
func (a *App) placeFact(l *Lib, it *Item) {
	place := ui.NewMemo(func() string {
		d := it.Data.Get()
		if d.FilePath == "" {
			return ""
		}
		dir := ""
		for _, f := range l.Folders.Get() {
			if f.ID == d.Folder {
				dir = filepath.Join(f.Path...)
			}
		}
		return filepath.Join(dir, filepath.Base(d.FilePath))
	})
	ui.Show(func() bool { return place.Get() != "" }, func() {
		fact("場所", func() {
			ui.Row().Style(factLink, s.Align(s.Start)).Label("ファイルの場所を開く").Tooltip("ファイルの場所を開く").
				OnClick(func() { mygo.Shell.ShowItemInFolder(it.Data.Peek().FilePath) }).Children(func() {
				ui.Text(place.Get).Style(s.MinWidth(0), s.Shrink(1))
				ui.Box().Style(center, s.Height(22), s.NoShrink(true)).Children(func() { ui.Icon(icExternal).Style(s.FontSize(13)) })
			})
		})
	})
}

// linkSection はノートのリンク先と、このノートにリンクしているノート。
func (a *App) linkSection(l *Lib, it *Item) {
	to := ui.NewMemoFunc(func() []*Item {
		l.Changed.Get()
		var out []*Item
		for _, id := range it.Data.Get().Links {
			if x := l.items[id]; x != nil && !slices.Contains(out, x) {
				out = append(out, x)
			}
		}
		return out
	}, slices.Equal)
	from := ui.NewMemoFunc(func() []*Item {
		l.Changed.Get()
		var out []*Item
		for _, x := range l.items {
			if x != it && slices.Contains(x.Data.Peek().Links, it.ID) {
				out = append(out, x)
			}
		}
		slices.SortFunc(out, func(x, y *Item) int {
			return strings.Compare(x.Data.Peek().Name+x.ID, y.Data.Peek().Name+y.ID)
		})
		return out
	}, slices.Equal)
	ui.Show(func() bool { return len(to.Get())+len(from.Get()) > 0 }, func() {
		a.section("リンク", func() {
			a.linkFact("リンク先", to.Get)
			a.linkFact("リンク元", from.Get)
		})
	})
}

func (a *App) linkFact(label string, items func() []*Item) {
	const most = 12
	ui.Show(func() bool { return len(items()) > 0 }, func() {
		fact(label, func() {
			ui.For(func() []*Item { x := items(); return x[:min(len(x), most)] }, func(x *Item) string { return x.ID }, func(x *Item) {
				name := func() string { return titleOf(x.Data.Get()) }
				ui.Row().Style(factLink, s.Align(s.Center), s.Height(24)).Label(name).OnClick(func() { a.openViewer(x.ID) }).Children(func() {
					ui.Icon(func() *ui.SVG { return kindIcon(kindOf(x.Data.Get())) }).Style(s.FontSize(13), s.NoShrink(true))
					ui.Text(name).Style(s.MinWidth(0), s.Shrink(1), oneLine)
				})
			})
			ui.Show(func() bool { return len(items()) > most }, func() {
				ui.Text(func() string { return fmt.Sprintf("ほか %s 件", countText(len(items())-most)) }).
					Style(s.FontSize(fsMeta), s.TextColor(cMuted), s.LineHeight(22.0/fsMeta))
			})
		})
	})
}

func isShortcut(d core.Item) bool { return !d.Note && strings.EqualFold(d.Ext, "url") }

func rowOf(rows []core.Row, label string) string {
	for _, r := range rows {
		if r.Label == label {
			return r.Value
		}
	}
	return ""
}

// kindRows は種類ごとの節に出す行。解像度は「ファイル」の節に出す。
func kindRows(rows []core.Row) []core.Row {
	return slices.DeleteFunc(slices.Clone(rows), func(r core.Row) bool { return r.Label == "解像度" || r.Value == "" })
}

var kindNames = map[Kind]string{KindImage: "画像", KindVideo: "動画", KindAudio: "音声", KindNote: "ノート", KindOther: "ファイル"}

// rowsTitle は種類ごとの節の題名。
func rowsTitle(d core.Item) string {
	k := kindOf(d)
	switch {
	case isShortcut(d):
		return "ページ"
	case k == KindOther:
		return "詳細"
	}
	return kindNames[k]
}

// formatLabel は「JPEG 画像」のような形式の呼び名。
func formatLabel(d core.Item) string {
	ext := strings.ToUpper(d.Ext)
	switch {
	case d.Note:
		return "ノート"
	case isShortcut(d):
		return "ショートカット"
	case strings.Contains(ext, "/"):
		return "フォルダ"
	case ext == "JPG":
		ext = "JPEG"
	case ext == "TIF":
		ext = "TIFF"
	}
	return strings.TrimSpace(ext + " " + kindNames[kindOf(d)])
}

func sizeText(n int64) string {
	if n < 0 {
		return "—"
	}
	units := []string{"B", "KB", "MB", "GB", "TB"}
	v, i := float64(n), 0
	for v >= 1024 && i < len(units)-1 {
		v /= 1024
		i++
	}
	if i == 0 || v >= 10 {
		return fmt.Sprintf("%.0f %s", v, units[i])
	}
	return fmt.Sprintf("%.1f %s", v, units[i])
}

func mtimeOf(d core.Item) time.Time {
	if d.Mtime <= 0 {
		return time.Time{}
	}
	return time.UnixMilli(int64(d.Mtime))
}

func timeText(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	return t.Local().Format("2006/01/02 15:04")
}

// stampText は RFC 3339 の日時を出す形にする。読めなければ空。
func stampText(v string) string {
	t, err := time.Parse(time.RFC3339, v)
	if err != nil {
		return ""
	}
	return timeText(t)
}
