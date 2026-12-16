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
	cardBox   = s.Of(s.NoShrink(true), s.Gap(6), s.Cursor(s.CursorPointer), s.Pressed(s.Scale(0.99)))
	cardFrame = s.Of(s.Width(s.Fill), s.AspectRatio(4.0/3), s.Radius(rMd), s.Overflow(s.Clip), s.Background(cLine),
		s.BorderWidth(1), s.BorderColor(cLine), s.GroupHover(s.BorderColor(cLineStrong)))
	cardCover = s.Of(cardFrame, s.Columns(s.Repeat(2, s.Fr(1))), s.Rows(s.Repeat(2, s.Fr(1))), s.Gap(2))
	cardName  = s.Of(s.FontSize(fsControl), s.FontWeight(s.Medium), s.TextColor(cInk), s.MinWidth(0), s.Shrink(1), oneLine)
	cardNote  = s.Of(s.FontSize(fsTiny), s.TextColor(cMuted), s.NoShrink(true))
	cardDrop  = s.Of(s.BorderWidth(2), s.BorderColor(cAccent), s.GroupHover(s.BorderColor(cAccent)))
	indexKey  = s.Of(s.Height(24), s.MinWidth(24), s.Padding(0, 6), s.Radius(rSm), center, s.FontSize(fsMeta), s.FontWeight(s.Medium),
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

func (c folderCard) cardID() string { return c.F.ID }

// folderLine はフォルダのカードと項目を並べる格子の 1 行。
type folderLine = gridRow[folderCard]

// folderCards はフォルダを木の順に並べ、子のフォルダの分を含む新しい項目を 4 つまで表紙にする。
// of が格納した並びなら、of の場所のすぐ中のフォルダだけを並べる。
func folderCards(l *Lib, of gridOf) []folderCard {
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
		c := folderCard{F: r.F, Covers: covers[r.F.ID]}
		if !of.nest {
			c.Parent = parentPath(r.F)
		} else if r.F.Parent != of.where.ID {
			continue
		}
		out = append(out, c)
	}
	return out
}

// hasInner は id のフォルダのすぐ中にフォルダがあるか。id が空ならライブラリの直下を見る。
func (l *Lib) hasInner(id string) bool {
	return slices.ContainsFunc(l.Folders.Get(), func(f Folder) bool { return f.Parent == id })
}

// foldersPage はすべてのフォルダをカードの格子に並べる。見えている行だけを作る。
func (a *App) foldersPage(of gridOf, live func() bool) {
	l := a.lib(of.where.Lib)
	if l == nil {
		return
	}
	cards := ui.NewMemoFunc(func() []folderCard { return folderCards(l, of) }, nil)
	lay := whileLive(live, func() flow[folderLine] {
		at := a.paneBox()
		width := at.width - 2*padGrid - wScrollbar
		return withCards(cards.Get(), justify(nil, at.left, width, rowTarget), at.left, width)
	})
	ask := a.thumbAsker()
	els := map[string]ui.Element{}
	ui.Column().Style(paneStill).ContextMenu(func(m *ui.Menu) {
		m.Item("新しいフォルダを作成…").Shortcut(ui.Cmd|ui.Shift, ui.KeyN).OnClick(a.newFolderHere)
	}).Children(func() {
		ui.Show(func() bool { return len(cards.Get()) == 0 }, func() {
			a.message(icFolder, "フォルダはまだありません", "", "新しいフォルダを作成", a.newFolderHere)
		}, func() {
			list := ui.List(func() []folderLine { return lay.Get().rows }, func(r folderLine) string { return r.key }, func(r folderLine, _ ui.ListRow) {
				if r.pad > 0 {
					ui.Box().Style(s.Height(r.pad))
					return
				}
				r.place(func(c folderCard) ui.Element {
					els[c.F.ID] = a.folderCardView(of, c, ask)
					return els[c.F.ID]
				})
			}).Style(s.Grow(1), s.Gap(gapGrid)).RowStyle(s.Of(flowLine, s.Padding(0, padGrid)))
			flowRows(list, lay, func(id string) ui.Element { return els[id] })
		})
	})
}

// folderKey と tagKey は、並べ直したフォルダのカードとタグを前の位置から動かす鍵。of を入れ、ほかのページにある同じフォルダから動かないようにする。
type folderKey struct {
	of gridOf
	id string
}

type tagKey struct{ letter, tag string }

func moveFrom(key any) s.Attr {
	return s.Of(ui.Animate(&ui.Transition{Animation: springFly, Colors: true, Opacity: true, Pose: true, Match: key}), s.Enter(s.Opacity(0)))
}

func (a *App) folderCardView(of gridOf, c folderCard, ask func(*Item)) ui.Element {
	w := Where{Lib: of.where.Lib, Kind: PlaceFolder, ID: c.F.ID}
	over := ui.NewSignal(false)
	// OnPointer で押したことを受け止め、カードの上から囲んで選ぶ操作を始めない
	card := ui.Column().Style(cardBox, moveFrom(folderKey{of, c.F.ID})).
		Group().Label(c.F.Name).
		OnPointer(func(ui.PointerEvent) {}).
		OnClick(func() { a.choose(w) }).
		ContextMenu(a.placeMenu(w))
	a.folderDrop(card, w.Lib, c.F.ID, over)
	if l := a.lib(w.Lib); l != nil {
		dragFolder(card, l, c.F.ID)
	}
	card.Children(func() {
		a.cover(c.Covers, ask).Style(s.When(over, cardDrop))
		ui.Row().Style(rowC, s.Gap(6), s.MinWidth(0)).Children(func() {
			if c.Parent != "" {
				ui.Text(c.Parent).Style(s.FontSize(fsControl), s.TextColor(cMuted), s.MinWidth(0), s.Shrink(1), oneLine)
			}
			ui.Text(c.F.Name).Style(cardName)
			ui.Spacer()
			ui.Text(countText(c.F.Count)).Style(cardNote)
		})
	})
	return card
}

// cover はフォルダの表紙。items の先頭の 4 つを 2 × 2 に並べる。
func (a *App) cover(items []*Item, ask func(*Item)) ui.Element {
	return ui.Box().Style(cardCover).Children(func() {
		for i := range 4 {
			ui.Box().Style(s.Overflow(s.Clip), s.Background(cCard), s.MinWidth(0), s.MinHeight(0)).Children(func() {
				if i < len(items) {
					it := items[i]
					a.thumbPic(it, cardMin/2, ask, false, func() {
						ui.Box().Style(fill, center).Children(func() {
							ui.Icon(kindIcon(kindOf(it.Data.Peek()))).Style(s.FontSize(18), s.TextColor(cFaint))
						})
					})
				}
			})
		}
	})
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
		if up, _ := splitTag(t); up != "" {
			idx.Kids[up] = append(idx.Kids[up], t)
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
func (a *App) tagsPage(l *Lib, live func() bool) {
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
			at := whileLive(live, a.paneBox)
			left := ui.NewMemo(func() float32 { return at.Get().left })
			cols := ui.NewMemo(func() int {
				w := at.Get().width - 2*padPage
				return max(1, int((w+tagColGap)/(tagColW+tagColGap)))
			})
			ui.ScrollView().Style(s.Grow(1), s.MinHeight(0)).Children(func() {
				ui.Column().Style(s.Dynamic(func() s.Attr {
					return s.Of(s.Margin(0, 0, 0, left.Get()), s.Width(at.Get().width), s.Padding(0, padPage, 24))
				})).Children(func() {
					ui.Dynamic(func() {
						x, n := idx.Get(), cols.Get()
						// 列の数が同じでも、サイドバーの開閉では前の位置から動くように作り直す
						left.Get()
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
			parent, _ := splitTag(t)
			open.Set(tagOpen{Letter: letter, Tag: parent})
			return
		}
		open.Set(tagOpen{Letter: letter, Tag: t})
	}
	name := t
	if letter != letterPinned {
		_, name = splitTag(t)
	}
	ui.Row().Style(tagCell, moveFrom(tagKey{letter, t}), s.When(on, chosenFace)).Label(t).
		OnClick(func() {
			a.choose(w)
		}).
		ContextMenu(a.placeMenu(w)).
		Children(func() {
			if kids {
				twist(on, kidTags, toggle)
			} else {
				ui.Box().Style(tagMark).Children(func() { ui.Box().Style(tagDot) })
			}
			ui.Text(name).Style(s.FontSize(fsControl), s.FontWeight(s.Medium), s.TextColor(cInk), s.MinWidth(0), s.Shrink(1), oneLine)
			ui.Text("("+countText(x.Counts[t])+")").Style(s.FontSize(fsMeta), s.TextColor(cMuted), s.NoShrink(true))
		})
}
