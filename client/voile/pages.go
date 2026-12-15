package main

import (
	"cmp"
	"maps"
	"slices"
	"strconv"
	"strings"
	"unicode"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"golang.org/x/text/unicode/norm"
)

const (
	cardMin   = 240
	cardGapX  = 12
	cardGapY  = 16
	padPage   = 16
	tagColW   = 220
	tagColGap = 16
)

var (
	cardCover = s.Of(s.Width(s.Fill), s.AspectRatio(4.0/3), s.Radius(rMd), s.Overflow(s.Clip), s.Background(cLine),
		s.BorderWidth(1), s.BorderColor(cLine), s.GroupHover(s.BorderColor(cLineStrong)),
		s.Columns(s.Repeat(2, s.Fr(1))), s.Rows(s.Repeat(2, s.Fr(1))), s.Gap(2))
	cardDrop = s.Of(s.BorderWidth(2), s.BorderColor(cAccent))
	indexKey = s.Of(s.Height(24), s.MinWidth(24), s.Padding(0, 6), s.Radius(rSm), center, s.FontSize(fsMeta), s.FontWeight(s.Medium),
		s.TextColor(cInk2), pressFace)
	tagSect = s.Of(s.Gap(2), s.Padding(14, 0, 16), s.BorderWidth(0, 0, 1, 0), s.BorderColor(cLine))
	// tagSlot は格子の 1 列分の場所。幅は余白を除いて分け合うので、行の空きにも同じ余白を付けないと列がそろわない
	tagSlot = s.Of(s.Basis(0), s.Grow(1), s.MinWidth(0), s.Padding(0, 8))
	tagCell = s.Of(tagSlot, rowC, s.Height(28), s.Gap(8), s.Radius(rSm), pressFace)
	tagMark = s.Of(s.Width(14), s.Height(14), s.NoShrink(true), center)
	tagDot  = s.Of(s.Width(6), s.Height(6), s.Radius(3), s.Background(cFaint))
	// 押せる範囲は 24 角に広げ、並びの幅は点と同じ 14 に保つ
	tagKids = s.Of(s.Width(24), s.Height(24), s.Margin(0, -5), s.NoShrink(true), center, s.FontSize(14), s.TextColor(cAccentInk),
		pressPart)
	tagBand = s.Of(s.Gap(2), s.Margin(2, 0, 4), s.Padding(6, 8), s.Radius(rMd), s.Background(cSide), s.Overflow(s.Clip), foldIn)
)

type folderCard struct {
	F      Folder
	Parent string
	Covers []*Item
}

// folderCards はフォルダを木の順に並べ、子のフォルダの分を含む新しい項目を 4 つまで表紙にする。
func folderCards(l *Lib) []folderCard {
	l.Changed.Get()
	newer := func(x, y *Item) int {
		return cmp.Or(cmp.Compare(y.Data.Peek().Mtime, x.Data.Peek().Mtime), cmp.Compare(x.ID, y.ID))
	}
	covers := map[string][]*Item{}
	for f, it := range l.byFolder(maps.Values(l.items)) {
		c := covers[f]
		if len(c) == 4 && newer(it, c[3]) > 0 {
			continue
		}
		i, _ := slices.BinarySearchFunc(c, it, newer)
		c = slices.Insert(c, i, it)
		covers[f] = c[:min(len(c), 4)]
	}
	var out []folderCard
	for _, r := range folderTree(l.Folders.Get(), nil) {
		out = append(out, folderCard{F: r.F, Parent: parentPath(r.F), Covers: covers[r.F.ID]})
	}
	return out
}

type cardRow struct {
	key   string
	pad   bool
	left  float32
	cards []folderCard
	blank int
}

func (r cardRow) ids() []string {
	out := make([]string, len(r.cards))
	for i, c := range r.cards {
		out[i] = c.F.ID
	}
	return out
}

// foldersPage はすべてのフォルダをカードの格子に並べる。見えている行だけを作る。
func (a *App) foldersPage(l *Lib) {
	if l == nil {
		return
	}
	cards := ui.NewMemoFunc(func() []folderCard { return folderCards(l) }, nil)
	width := func() float32 { return a.paneWidth() - 2*padPage }
	cols := ui.NewMemo(func() int { return max(1, int((width()+cardGapX)/(cardMin+cardGapX))) })
	lay := ui.NewMemoFunc(func() flow[cardRow] {
		all, n, p := cards.Get(), cols.Get(), a.pane()
		out := flow[cardRow]{rows: []cardRow{{key: "top", pad: true}}, at: map[string]int{}}
		for i := 0; i < len(all); i += n {
			part := all[i:min(i+n, len(all))]
			for _, c := range part {
				out.at[c.F.ID] = len(out.rows)
			}
			out.rows = append(out.rows, cardRow{key: part[0].F.ID, left: p.left(), cards: part, blank: n - len(part)})
		}
		out.rows = append(out.rows, cardRow{key: "end", pad: true})
		return out
	}, nil)
	ask := a.thumbAsker()
	els := map[string]ui.Element{}
	ui.Column().Style(paneStill).Children(func() {
		ui.Show(func() bool { return len(cards.Get()) == 0 }, func() {
			a.message(icFolder, "フォルダはまだありません", "", "", nil)
		}, func() {
			list := ui.List(func() []cardRow { return lay.Get().rows }, func(r cardRow) string { return r.key }, func(r cardRow, _ ui.ListRow) {
				if r.pad {
					ui.Box().Style(s.Height(0))
					return
				}
				ui.Row().Style(s.Margin(0, 0, 0, r.left), s.Width(width), s.NoShrink(true), s.Gap(cardGapX), s.Align(s.Start)).Children(func() {
					for _, c := range r.cards {
						els[c.F.ID] = a.folderCardView(l, c, ask)
					}
					for range r.blank {
						ui.Box().Style(s.Grow(1), s.Basis(0), s.MinWidth(0))
					}
				})
			}).Style(s.Grow(1), s.Gap(cardGapY)).RowStyle(s.Padding(0, padPage))
			flowRows(list, lay, func(id string) ui.Element { return els[id] })
		})
	})
}

// folderKey と tagKey は、並べ直したフォルダのカードとタグを前の位置から動かす鍵。
type folderKey string

type tagKey struct{ letter, tag string }

func moveFrom(key any) s.Attr {
	return s.Of(ui.Animate(&ui.Transition{Animation: springFly, Colors: true, Opacity: true, Pose: true, Match: key}), s.Enter(s.Opacity(0)))
}

func (a *App) folderCardView(l *Lib, c folderCard, ask func(*Item)) ui.Element {
	w := Where{Lib: l.ID, Kind: PlaceFolder, ID: c.F.ID}
	over := ui.NewSignal(false)
	card := ui.Column().Style(s.Grow(1), s.Basis(0), s.MinWidth(0), s.Gap(6), s.Cursor(s.CursorPointer), s.Pressed(s.Scale(0.99)),
		moveFrom(folderKey(c.F.ID))).
		Group().Label(c.F.Name).
		OnClick(func() { a.choose(w) }).
		ContextMenu(func(m *ui.Menu) {
			m.Item("開く").OnClick(func() { a.choose(w) })
			a.pinMenuItem(m, Pin{Kind: PlaceFolder, ID: c.F.ID})
		})
	a.folderDrop(card, l.ID, c.F.ID, over)
	card.Children(func() {
		ui.Box().Style(cardCover, s.When(over, cardDrop)).Children(func() {
			for i := range 4 {
				ui.Box().Style(s.Overflow(s.Clip), s.Background(cCard), s.MinWidth(0), s.MinHeight(0)).Children(func() {
					if i < len(c.Covers) {
						it := c.Covers[i]
						a.thumbPic(it, cardMin/2, ask, false, func() {
							ui.Box().Style(fill, center).Children(func() {
								ui.Icon(kindIcon(kindOf(it.Data.Peek()))).Style(s.FontSize(18), s.TextColor(cFaint))
							})
						})
					}
				})
			}
		})
		ui.Row().Style(rowC, s.Gap(6), s.MinWidth(0)).Children(func() {
			if c.Parent != "" {
				ui.Text(c.Parent).Style(s.FontSize(fsControl), s.TextColor(cMuted), s.MinWidth(0), s.Shrink(1), oneLine)
			}
			ui.Text(c.F.Name).Style(s.FontSize(fsControl), s.FontWeight(s.Medium), s.TextColor(cInk), s.MinWidth(0), s.Shrink(1), oneLine)
			ui.Spacer()
			ui.Text(countText(c.F.Count)).Style(s.FontSize(fsTiny), s.TextColor(cMuted), s.NoShrink(true))
		})
	})
	return card
}

const (
	letterPinned = "ピン留め"
	letterDigits = "0〜9"
	letterOther  = "その他"
)

// letters は索引の段の並び。タグのある段だけを出す。
var letters = func() []string {
	out := []string{letterPinned}
	for c := 'A'; c <= 'Z'; c++ {
		out = append(out, string(c))
	}
	out = append(out, "あ", "か", "さ", "た", "な", "は", "ま", "や", "ら", "わ")
	return append(out, letterDigits, letterOther)
}()

// kanaRows は行ごとの先頭のひらがなと、その行の段。ひらがなは行ごとに続いて並ぶので、どの先頭より後ろかで行が決まる。
var kanaRows = []struct {
	start rune
	row   string
}{
	{'ぁ', "あ"}, {'か', "か"}, {'さ', "さ"}, {'た', "た"}, {'な', "な"},
	{'は', "は"}, {'ま', "ま"}, {'ゃ', "や"}, {'ら', "ら"}, {'ゎ', "わ"},
}

// foldKana は NFKC で正規化し、カタカナをひらがなにする。
func foldKana(v string) string {
	return strings.Map(func(r rune) rune {
		if r >= 'ァ' && r <= 'ヶ' {
			return r - 0x60
		}
		return r
	}, norm.NFKC.String(v))
}

// letterOf はタグの名前の先頭の文字で索引の段を決める。数字は 0〜9 にまとめ、漢字と記号はその他にする。
func letterOf(tag string) string {
	f := []rune(foldKana(tag))
	if len(f) == 0 {
		return letterOther
	}
	c := f[0]
	switch {
	case c == 'ゔ':
		return "あ"
	case c == 'ゕ' || c == 'ゖ':
		return "か"
	case c >= 'ぁ' && c <= 'ゖ':
		row := "あ"
		for _, k := range kanaRows {
			if c >= k.start {
				row = k.row
			}
		}
		return row
	case c < unicode.MaxASCII && unicode.IsLetter(c):
		return string(unicode.ToUpper(c))
	case c >= '0' && c <= '9':
		return letterDigits
	}
	return letterOther
}

type tagGroup struct {
	Letter string
	Tags   []string
}

// tagIndex はタグのページの中身。段には上位のタグ（ピン留めの段はピン留めしたタグ）を並べ、サブタグは kids から引く。
type tagIndex struct {
	Groups []tagGroup
	Kids   map[string][]string
	Counts map[string]int
}

func tagIndexOf(counts map[string]int, pins []Pin) tagIndex {
	keys := map[string]string{}
	key := func(v string) string {
		k, ok := keys[v]
		if !ok {
			k = strings.ToLower(foldKana(v))
			keys[v] = k
		}
		return k
	}
	names := make([]string, 0, len(counts))
	for t := range counts {
		names = append(names, t)
	}
	slices.SortFunc(names, func(x, y string) int {
		xs, ys := strings.Split(x, "/"), strings.Split(y, "/")
		for i := range min(len(xs), len(ys)) {
			if c := cmp.Or(cmp.Compare(key(xs[i]), key(ys[i])), cmp.Compare(xs[i], ys[i])); c != 0 {
				return c
			}
		}
		return cmp.Compare(len(xs), len(ys))
	})
	idx := tagIndex{Kids: map[string][]string{}, Counts: counts}
	rows := map[string][]string{}
	for _, p := range pins {
		if p.Kind == PlaceTag && counts[p.ID] > 0 {
			rows[letterPinned] = append(rows[letterPinned], p.ID)
		}
	}
	for _, t := range names {
		if i := strings.LastIndexByte(t, '/'); i >= 0 {
			idx.Kids[t[:i]] = append(idx.Kids[t[:i]], t)
			continue
		}
		l := letterOf(t)
		rows[l] = append(rows[l], t)
	}
	for _, l := range letters {
		if r := rows[l]; len(r) > 0 {
			idx.Groups = append(idx.Groups, tagGroup{Letter: l, Tags: r})
		}
	}
	return idx
}

// tagOpen は展開しているタグ。その段の中で、Tag とその親をたどったタグが開いている。
type tagOpen struct {
	Letter string
	Tag    string
}

func (o tagOpen) has(letter, tag string) bool {
	return o.Letter == letter && (o.Tag == tag || strings.HasPrefix(o.Tag, tag+"/"))
}

// tagsPage はすべてのタグを名前の先頭の文字の段に分け、段ごとに見出しを置いて上位のタグを格子に並べる。
// 名前を押すとそのタグを開き、サブタグのあるタグは左の矢印を押すと下に子を展開する。
func (a *App) tagsPage(l *Lib) {
	if l == nil {
		return
	}
	idx := ui.NewMemoFunc(func() tagIndex { return tagIndexOf(l.tagCounts(), a.pins.Get()) }, nil)
	open := ui.NewSignal(tagOpen{})
	heads := map[string]ui.Element{}
	ui.Column().Style(paneStill).Children(func() {
		ui.Show(func() bool { return len(idx.Get().Groups) == 0 }, func() {
			a.message(icTag, "タグはまだありません", "", "", nil)
		}, func() {
			ui.Row().Style(s.Wrap(true), s.Gap(2), s.Padding(12, padPage, 8), s.NoShrink(true), s.BorderWidth(0, 0, 1, 0), s.BorderColor(cLine), a.paneRow()).
				Label("索引").Children(func() {
				ui.For(func() []tagGroup { return idx.Get().Groups }, func(g tagGroup) string { return g.Letter }, func(g tagGroup) {
					ui.Box().Style(indexKey).OnClick(func() {
						if el, ok := heads[g.Letter]; ok && el.Valid() {
							anim := springGlide
							el.ScrollIntoView(ui.ScrollIntoViewOptions{Align: s.Start, Animation: &anim})
						}
					}).Children(func() { ui.Text(g.Letter) })
				})
			})
			cols := ui.NewMemo(func() int {
				w := a.paneWidth() - 2*padPage
				return max(1, int((w+tagColGap)/(tagColW+tagColGap)))
			})
			ui.ScrollView().Style(s.Grow(1), s.MinHeight(0)).Children(func() {
				ui.Column().Style(s.Dynamic(func() s.Attr {
					return s.Of(s.Margin(0, 0, 0, a.pane().left()), s.Width(a.paneWidth()), s.Padding(0, padPage, 24))
				})).Children(func() {
					ui.Dynamic(func() {
						x, n := idx.Get(), cols.Get()
						a.pane()
						for _, g := range x.Groups {
							heads[g.Letter] = ui.Column().Style(tagSect).Label(g.Letter).Children(func() {
								ui.Row().Style(rowC, s.Gap(6), s.Height(30), s.Padding(0, 4), s.NoShrink(true), moveFrom(tagKey{letter: g.Letter})).Children(func() {
									ui.Text(g.Letter).Style(s.FontSize(fsTitle), s.FontWeight(s.Bold), s.TextColor(cInk))
									ui.Text("("+strconv.Itoa(len(g.Tags))+")").Style(s.FontSize(fsMeta), s.TextColor(cMuted))
								})
								a.tagGrid(l, x, g.Letter, g.Tags, n, open)
							})
						}
					})
				})
			})
		})
	})
}

// tagGrid は tags を n 列の格子に並べ、展開しているタグがある行の下にその子を並べる。
func (a *App) tagGrid(l *Lib, x tagIndex, letter string, tags []string, n int, open *ui.Signal[tagOpen]) {
	for i := 0; i < len(tags); i += n {
		row := tags[i:min(i+n, len(tags))]
		ui.Row().Style(s.Gap(tagColGap)).Children(func() {
			for _, t := range row {
				a.tagCell(l, x, letter, t, open)
			}
			for range n - len(row) {
				ui.Box().Style(tagSlot)
			}
		})
		shown := func() string {
			o := open.Get()
			for _, t := range row {
				if len(x.Kids[t]) > 0 && o.has(letter, t) {
					return t
				}
			}
			return ""
		}
		ui.DynamicOn(shown, func(t string) {
			if t == "" {
				return
			}
			ui.Column().Style(tagBand).Label(t + "のサブタグ").Children(func() {
				a.tagGrid(l, x, letter, x.Kids[t], n, open)
			})
		})
	}
}

func (a *App) tagCell(l *Lib, x tagIndex, letter, t string, open *ui.Signal[tagOpen]) {
	kids := len(x.Kids[t]) > 0
	on := func() bool { return kids && open.Get().has(letter, t) }
	w := Where{Lib: l.ID, Kind: PlaceTag, ID: t}
	toggle := func() {
		if open.Peek().has(letter, t) {
			parent := ""
			if i := strings.LastIndexByte(t, '/'); i >= 0 {
				parent = t[:i]
			}
			open.Set(tagOpen{Letter: letter, Tag: parent})
			return
		}
		open.Set(tagOpen{Letter: letter, Tag: t})
	}
	name := t
	if letter != letterPinned {
		name = t[strings.LastIndexByte(t, '/')+1:]
	}
	ui.Row().Style(tagCell, moveFrom(tagKey{letter, t}), s.When(on, chosenFace)).Label(t).
		OnClick(func() {
			a.choose(w)
		}).
		ContextMenu(func(m *ui.Menu) {
			m.Item("開く").OnClick(func() { a.choose(w) })
			a.pinMenuItem(m, Pin{Kind: PlaceTag, ID: t})
		}).
		Children(func() {
			if kids {
				ui.Box().Style(tagKids, s.When(on, s.Rotate(90))).
					Tooltip(func() string {
						if on() {
							return "サブタグを閉じる"
						}
						return "サブタグを表示"
					}).
					OnClick(toggle).Children(func() { ui.Icon(icChevR) })
			} else {
				ui.Box().Style(tagMark).Children(func() { ui.Box().Style(tagDot) })
			}
			ui.Text(name).Style(s.FontSize(fsControl), s.FontWeight(s.Medium), s.TextColor(cInk), s.MinWidth(0), s.Shrink(1), oneLine)
			ui.Text("("+countText(x.Counts[t])+")").Style(s.FontSize(fsMeta), s.TextColor(cMuted), s.NoShrink(true))
		})
}
