package main

import (
	"cmp"
	"path"
	"slices"
	"strings"
	"unicode/utf8"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/4OF-fof/patchouli/sdk/go/core"
)

const (
	wChoice = 128
	hChoice = 88
	// maxChoices は一度に並べる再リンク先の数。これより多ければ検索欄で絞ってもらう
	maxChoices = 8
)

var (
	orphanRow  = s.Of(s.Gap(10), s.Padding(14, padPage, 16), s.BorderWidth(0, 0, 1, 0), s.BorderColor(cLine))
	choiceBox  = s.Of(s.Width(wChoice), s.Gap(6), s.NoShrink(true), s.Cursor(s.CursorPointer), s.Pressed(s.Scale(0.985)))
	choiceFace = s.Of(s.Width(s.Fill), s.Height(hChoice), center, s.Background(cCard), s.Radius(rMd))
)

var orphanKinds = map[string]string{"asset": "素材", "folderItem": "フォルダの素材", "group": "フォルダ"}

// orphanPage はファイルのない情報のページの状態。行は見えているあいだだけ作るので、選んだ先と検索の語はここに持つ。
type orphanPage struct {
	a     *App
	l     *Lib
	files *ui.Memo[map[string]*Item]
	ask   func(*Item)
	state map[string]*orphanState
}

type orphanState struct {
	to    *ui.Signal[string]
	query *ui.Signal[string]
	busy  *ui.Signal[bool]
}

// orphansPage は本体のファイルが見つからない情報を並べ、名前を変えた先に再リンクするか、削除してもらう。
func (a *App) orphansPage(l *Lib, live func() bool) {
	if l == nil {
		return
	}
	list := whileLive(live, l.Orphans.Get)
	p := &orphanPage{a: a, l: l, ask: a.thumbAsker(), state: map[string]*orphanState{}}
	p.files = whileLive(live, func() map[string]*Item {
		l.Changed.Get()
		return l.byPath()
	})
	ui.Column().Style(a.paneFill()).Children(func() {
		ui.Show(func() bool { return len(list.Get()) == 0 }, func() {
			ui.Column().Style(fill, center).Children(func() { notice(icCheck, "ファイルのない情報はありません", "", "", nil) })
		}, func() {
			ui.Text(func() string {
				text := "アプリの外部で名前を変更または削除された項目の、タグやメモなどの情報です。変更後の項目に再リンクするか、削除します。"
				if l.Info.Get().Secret {
					return text
				}
				return text + "削除した情報は OS のごみ箱に移動します。"
			}).Style(s.NoShrink(true), s.Padding(14, padPage), s.FontSize(fsControl), s.TextColor(cMuted), s.LineHeight(1.6),
				s.BorderWidth(0, 0, 1, 0), s.BorderColor(cLine))
			ui.List(list.Get, func(o core.Orphan) string { return o.Meta }, func(o core.Orphan, _ ui.ListRow) { p.row(o) }).
				Style(s.Grow(1), s.MinHeight(0))
		})
	})
}

func (p *orphanPage) row(o core.Orphan) {
	st := p.state[o.Meta]
	if st == nil {
		st = &orphanState{to: ui.NewSignal(""), query: ui.NewSignal(""), busy: ui.NewSignal(false)}
		p.state[o.Meta] = st
	}
	all := closestNames(o.Name, o.Candidates)
	found := ui.NewMemoFunc(func() []string {
		query := foldName(st.query.Get())
		return slices.DeleteFunc(slices.Clone(all), func(name string) bool { return !strings.Contains(foldName(name), query) })
	}, slices.Equal)
	// 見えている候補だけを選んだことにし、1 つしかなければそれを選ぶ
	to := func() string {
		shown := found.Get()
		shown = shown[:min(len(shown), maxChoices)]
		if len(shown) == 1 {
			return shown[0]
		}
		if name := st.to.Get(); slices.Contains(shown, name) {
			return name
		}
		return ""
	}
	del := "削除"
	if p.l.Info.Peek().Secret {
		del = "完全に削除…"
	}
	ui.Column().Style(orphanRow).Children(func() {
		ui.Row().Style(rowC, s.Gap(8), s.MinHeight(hControl)).Children(func() {
			ui.Text(o.Name).Style(cardName)
			note := orphanKinds[o.Kind]
			if o.Place != "" {
				note += "・" + strings.ReplaceAll(o.Place, "/", " › ")
			}
			ui.Text(note).Style(crumbText, shrinkFirst)
			ui.Spacer()
			if len(all) > maxChoices {
				ui.SearchField(st.query).Placeholder("再リンク先を検索").Label("再リンク先を検索").Style(s.Width(200), s.Height(hControl), s.FontSize(fsControl))
			}
			if len(all) > 0 {
				ui.Button("再リンク").Disabled(func() bool { return to() == "" || st.busy.Get() }).
					OnClick(func() { p.relink(o, st, ui.Untrack(to)) }).Style(s.NoShrink(true))
			}
			ui.Button(del).Disabled(st.busy.Get).OnClick(func() { p.discard(o, st) }).Style(s.NoShrink(true), s.TextColor(cDanger))
		})
		if len(all) == 0 {
			ui.Text("同じ場所に再リンクできる項目がありません").Style(s.FontSize(fsControl), s.TextColor(cFaint))
			return
		}
		ui.DynamicOn(func() string { return foldName(st.query.Get()) }, func(string) {
			names := ui.Untrack(found.Get)
			ui.Row().Style(s.Wrap(true), s.Align(s.Start), s.Gap(12), fadeSwap).Children(func() {
				for _, name := range names[:min(len(names), maxChoices)] {
					p.choice(o, name, func() bool { return to() == name }, func() { st.to.Set(name) })
				}
				switch n := len(names) - maxChoices; {
				case len(names) == 0:
					ui.Text("一致する項目がありません").Style(s.FontSize(fsControl), s.TextColor(cFaint))
				case n > 0:
					ui.Text("ほか "+numberText(n)+" 件").Style(crumbText, s.Height(hChoice), center)
				}
			})
		})
	})
}

// choice は再リンク先の候補。ふつうのフォルダは印だけ、ほかはサムネイルを出す。
func (p *orphanPage) choice(o core.Orphan, name string, on func() bool, pick func()) {
	ui.Column().Style(choiceBox).Label(name).Tooltip(name).OnClick(pick).Children(func() {
		ui.Box().Style(choiceFace).Children(func() {
			ui.Box().Style(ring, s.When(on, ringOn))
			ui.DynamicOn(func() *Item { return p.files.Get()[strings.ToLower(path.Join(o.Place, name))] }, func(it *Item) {
				icon := func(icon *ui.SVG, color s.Color) {
					ui.Box().Style(fill, center).Children(func() { ui.Icon(icon).Style(s.FontSize(22), s.TextColor(color)) })
				}
				switch {
				case o.Kind == "group":
					icon(icFolder, cFolder)
				case it == nil:
					icon(icFile, cMuted)
				default:
					ui.Box().Style(mediaClip).Children(func() {
						p.a.thumbPic(it, wChoice, p.ask, false, func() { icon(kindIcon(kindOf(it.Data.Peek())), cMuted) })
					})
				}
			})
		})
		ui.Text(name).Style(s.FontSize(fsMeta), s.TextColor(cInk2), oneLine, s.When(on, s.TextColor(cAccentInk)))
	})
}

func (p *orphanPage) relink(o core.Orphan, st *orphanState, to string) {
	p.send(st, "orphans.relink", map[string]any{"library": p.l.ID, "meta": o.Meta, "to": to}, "再リンクに失敗しました")
}

// discard は情報を OS のごみ箱に移す。秘匿ライブラリではそのまま消えるので、先に確かめる。
func (p *orphanPage) discard(o core.Orphan, st *orphanState) {
	run := func() {
		p.send(st, "orphans.discard", map[string]any{"library": p.l.ID, "meta": o.Meta}, "削除に失敗しました")
	}
	if p.l.Info.Peek().Secret {
		p.a.alert("「"+o.Name+"」の情報を完全に削除しますか？", "ライブラリから削除され、元に戻せません。", "完全に削除", run)
		return
	}
	run()
}

// send は失敗だけを知らせる。終わったことは行が消えて分かり、トーストは次の行のボタンを隠す。
func (p *orphanPage) send(st *orphanState, method string, params map[string]any, failed string) {
	if st.busy.Peek() {
		return
	}
	st.busy.Set(true)
	go func() {
		err := p.a.call(method, params, nil)
		p.a.post(func() {
			st.busy.Set(false)
			if err != nil {
				p.a.fail(failed, err)
			}
		})
	}()
}

// byPath は項目を、フォルダの道筋とファイルの名前をつないだもので引く表。コアは拡張子を小文字にして返すので、すべて小文字にそろえる。
func (l *Lib) byPath() map[string]*Item {
	dirs := make(map[string]string, len(l.folders))
	for id, names := range core.Paths(l.folders) {
		dirs[id] = strings.Join(names, "/")
	}
	out := make(map[string]*Item, len(l.items))
	for _, it := range l.items {
		d := it.Data.Peek()
		out[strings.ToLower(path.Join(dirs[d.Folder], titleOf(d)))] = it
	}
	return out
}

func foldName(v string) string { return strings.ToLower(strings.TrimSpace(v)) }

// closestNames は names を name に近い順に並べる。拡張子が同じもの、頭の文字が長くそろうものを先にする。
func closestNames(name string, names []string) []string {
	type near struct {
		name, fold string
		ext        int
		head       int
	}
	base := foldName(name)
	list := make([]near, len(names))
	for i, n := range names {
		other := foldName(n)
		list[i].name, list[i].fold = n, other
		if path.Ext(other) != path.Ext(base) {
			list[i].ext = 1
		}
		for rest := base; rest != "" && other != ""; {
			x, w := utf8.DecodeRuneInString(rest)
			y, v := utf8.DecodeRuneInString(other)
			if x != y {
				break
			}
			rest, other = rest[w:], other[v:]
			list[i].head++
		}
	}
	slices.SortFunc(list, func(x, y near) int {
		return cmp.Or(cmp.Compare(x.ext, y.ext), cmp.Compare(y.head, x.head), cmp.Compare(x.fold, y.fold))
	})
	out := make([]string, len(list))
	for i, n := range list {
		out[i] = n.name
	}
	return out
}
