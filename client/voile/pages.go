package main

import (
	"cmp"
	"slices"
	"strings"
	"unicode"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"golang.org/x/text/unicode/norm"
)

const (
	cardMin      = 240
	cardGapX     = 12
	cardGapY     = 16
	padPage      = 16
	tagColW      = 240
	tagColGap    = 24
	tagHeadH     = 30
	tagHeadGap   = 4
	tagLineH     = 26
	tagGroupGap  = 20
	tagPadTop    = 20
	tagPadBottom = 24
)

var (
	cardCover = s.Of(s.Width(s.Fill), s.AspectRatio(4.0/3), s.Radius(rMd), s.Overflow(s.Clip), s.Background(cLine),
		s.BorderWidth(1), s.BorderColor(cLine), s.GroupHover(s.BorderColor(cLineStrong)),
		s.Columns(s.Repeat(2, s.Fr(1))), s.Rows(s.Repeat(2, s.Fr(1))), s.Gap(2))
	cardDrop = s.Of(s.BorderWidth(2), s.BorderColor(cAccent))
	indexKey = s.Of(s.Height(24), s.MinWidth(24), s.Padding(0, 6), s.Radius(rSm), center, s.FontSize(fsMeta), s.FontWeight(s.Medium),
		s.TextColor(cInk2), s.Cursor(s.CursorPointer), s.Hover(s.Background(cHover), s.TextColor(cInk)))
	tagHead = s.Of(rowC, s.Height(tagHeadH), s.Margin(0, 0, tagHeadGap), s.FontSize(fsTitle), s.FontWeight(s.Bold), s.TextColor(cAccentInk),
		s.BorderWidth(0, 0, 1, 0), s.BorderColor(cLine))
	tagLineRow = s.Of(rowC, s.Height(tagLineH), s.Gap(8), s.Padding(0, 6), s.Radius(rSm), s.Cursor(s.CursorPointer),
		s.Hover(s.Background(cHover)))
)

type folderCard struct {
	F      Folder
	Parent string
	Covers []*Item
}

// folderCards はフォルダを木の順に並べ、直下の新しい項目を 4 つまで表紙にする。
func folderCards(l *Lib) []folderCard {
	l.Changed.Get()
	newer := func(x, y *Item) int {
		return cmp.Or(cmp.Compare(y.Data.Peek().Mtime, x.Data.Peek().Mtime), cmp.Compare(x.ID, y.ID))
	}
	covers := map[string][]*Item{}
	for _, it := range l.items {
		f := it.Data.Peek().Folder
		if f == "" {
			continue
		}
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
		parent := ""
		if n := len(r.F.Path); n > 1 {
			parent = strings.Join(r.F.Path[:n-1], " › ") + " › "
		}
		out = append(out, folderCard{F: r.F, Parent: parent, Covers: covers[r.F.ID]})
	}
	return out
}

type cardRow struct {
	key   string
	pad   bool
	cards []folderCard
	blank int
}

// foldersPage はすべてのフォルダをカードの格子に並べる。見えている行だけを作る。
func (a *App) foldersPage(l *Lib) {
	if l == nil {
		return
	}
	cards := ui.NewMemoFunc(func() []folderCard { return folderCards(l) }, nil)
	wrap := ui.Column().Style(absFill)
	size := wrap.Size()
	cols := ui.NewMemo(func() int {
		w := size.Get().Width - 2*padPage
		return max(1, int((w+cardGapX)/(cardMin+cardGapX)))
	})
	rows := ui.NewMemoFunc(func() []cardRow {
		all, n := cards.Get(), cols.Get()
		out := []cardRow{{key: "top", pad: true}}
		for i := 0; i < len(all); i += n {
			part := all[i:min(i+n, len(all))]
			out = append(out, cardRow{key: part[0].F.ID, cards: part, blank: n - len(part)})
		}
		return append(out, cardRow{key: "end", pad: true})
	}, nil)
	ask := a.thumbAsker()
	wrap.Children(func() {
		ui.Show(func() bool { return len(cards.Get()) == 0 }, func() {
			a.message(icFolder, "フォルダはまだありません", "", "", nil)
		}, func() {
			ui.List(rows.Get, func(r cardRow) string { return r.key }, func(r cardRow, _ ui.ListRow) {
				if r.pad {
					ui.Box().Style(s.Height(0))
					return
				}
				ui.Row().Style(s.Width(s.Fill), s.Gap(cardGapX), s.Align(s.Start)).Children(func() {
					for _, c := range r.cards {
						a.folderCardView(l, c, ask)
					}
					for range r.blank {
						ui.Box().Style(s.Grow(1), s.Basis(0), s.MinWidth(0))
					}
				})
			}).Style(s.Grow(1), s.Gap(cardGapY)).RowStyle(s.Padding(0, padPage))
		})
	})
}

func (a *App) folderCardView(l *Lib, c folderCard, ask func(*Item)) {
	w := Where{Lib: l.ID, Kind: PlaceFolder, ID: c.F.ID}
	over := ui.NewSignal(false)
	card := ui.Column().Style(s.Grow(1), s.Basis(0), s.MinWidth(0), s.Gap(6), s.Cursor(s.CursorPointer), s.Pressed(s.Scale(0.99)),
		ui.Animate(&ui.Transition{Animation: springLift})).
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
						a.thumbPic(it, 240, ask, false, func() {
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

type tagLine struct {
	Tag   string
	Depth int
	Count int
}

type tagGroup struct {
	Letter string
	Lines  []tagLine
}

// tagGroups はタグを段に分ける。ピン留めしたタグを先頭の段に置き、サブタグは親の下に並べる。
func tagGroups(counts map[string]int, pins []Pin) []tagGroup {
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
	rows := map[string][]tagLine{}
	for _, p := range pins {
		if n := counts[p.ID]; p.Kind == PlaceTag && n > 0 {
			rows[letterPinned] = append(rows[letterPinned], tagLine{Tag: p.ID, Count: n})
		}
	}
	for _, t := range names {
		top, _, _ := strings.Cut(t, "/")
		l := letterOf(top)
		rows[l] = append(rows[l], tagLine{Tag: t, Depth: strings.Count(t, "/"), Count: counts[t]})
	}
	var out []tagGroup
	for _, l := range letters {
		if r := rows[l]; len(r) > 0 {
			out = append(out, tagGroup{Letter: l, Lines: r})
		}
	}
	return out
}

// tagPiece は列に入れる段のひとかたまり。段が列の下に収まらないときは、続きを次の列の先頭に置く。
type tagPiece struct {
	Letter string
	Head   bool
	Lines  []tagLine
}

// flowTags は段を上から下へ詰め、height を超えるところで次の列へ送る。見出しは最初の行と同じ列に置く。
func flowTags(groups []tagGroup, height float32) [][]tagPiece {
	var cols [][]tagPiece
	var col []tagPiece
	var used float32
	next := func() {
		if len(col) > 0 {
			cols = append(cols, col)
		}
		col, used = nil, 0
	}
	for _, g := range groups {
		lines, head := g.Lines, true
		for len(lines) > 0 {
			var top float32
			if len(col) > 0 {
				top = tagGroupGap
			}
			if head {
				top += tagHeadH + tagHeadGap
			}
			room := int((height - used - top) / tagLineH)
			if room < 1 && len(col) > 0 {
				next()
				continue
			}
			n := min(max(room, 1), len(lines))
			col = append(col, tagPiece{Letter: g.Letter, Head: head, Lines: lines[:n]})
			used += top + float32(n)*tagLineH
			lines, head = lines[n:], false
			if len(lines) > 0 {
				next()
			}
		}
	}
	next()
	return cols
}

// tagsPage はすべてのタグを、名前の先頭の文字で分けた段に並べる。段は上から下へ詰めて列を送り、横にスクロールする。上の索引で段へ移る。
func (a *App) tagsPage(l *Lib) {
	if l == nil {
		return
	}
	groups := ui.NewMemoFunc(func() []tagGroup { return tagGroups(l.tagCounts(), a.pins.Get()) }, nil)
	ui.Column().Style(absFill).Children(func() {
		ui.Show(func() bool { return len(groups.Get()) == 0 }, func() {
			a.message(icTag, "タグはまだありません", "", "", nil)
		}, func() {
			scroll := ui.NewScrollState()
			var columns *ui.Memo[[][]tagPiece]
			ui.Row().Style(s.Wrap(true), s.Gap(2), s.Padding(12, padPage, 8), s.NoShrink(true), s.BorderWidth(0, 0, 1, 0), s.BorderColor(cLine)).
				Label("索引").Children(func() {
				ui.For(groups.Get, func(g tagGroup) string { return g.Letter }, func(g tagGroup) {
					ui.Box().Style(indexKey).OnClick(func() {
						for i, col := range columns.Peek() {
							if slices.ContainsFunc(col, func(p tagPiece) bool { return p.Head && p.Letter == g.Letter }) {
								anim := springGlide
								scroll.ScrollTo(float32(i)*(tagColW+tagColGap), 0, anim)
								return
							}
						}
					}).Children(func() { ui.Text(g.Letter) })
				})
			})
			area := ui.ScrollView()
			size := area.Size()
			columns = ui.NewMemoFunc(func() [][]tagPiece {
				return flowTags(groups.Get(), size.Get().Height-tagPadTop-tagPadBottom)
			}, nil)
			// 縦のホイールでも横に送る。横に動かす指の操作とホイールはそのまま渡す
			area.Style(s.Overflow(s.ScrollX), s.Grow(1), s.MinHeight(0)).TrackScroll(scroll).OnScroll(func(ev ui.ScrollEvent) bool {
				if ev.DX != 0 || ev.DY == 0 || ev.Mods&ui.Shift != 0 {
					return false
				}
				scroll.ScrollTo(min(max(scroll.X()+ev.DY, 0), scroll.MaxX()), 0)
				return true
			}).Children(func() {
				ui.Row().Style(s.Align(s.Start), s.Gap(tagColGap), s.Padding(tagPadTop, padPage, tagPadBottom)).Children(func() {
					ui.Dynamic(func() {
						for _, col := range columns.Get() {
							ui.Column().Style(s.Width(tagColW), s.NoShrink(true)).Children(func() {
								for i, p := range col {
									a.tagPiece(l, p, i > 0)
								}
							})
						}
					})
				})
			})
		})
	})
}

func (a *App) tagPiece(l *Lib, p tagPiece, gap bool) {
	col := ui.Column()
	if gap {
		col.Style(s.Margin(tagGroupGap, 0, 0))
	}
	col.Label(p.Letter).Children(func() {
		if p.Head {
			ui.Row().Style(tagHead).Children(func() { ui.Text(p.Letter) })
		}
		for _, t := range p.Lines {
			w := Where{Lib: l.ID, Kind: PlaceTag, ID: t.Tag}
			ui.Row().Style(tagLineRow, s.Padding(0, 6, 0, float32(6+t.Depth*16))).Label(t.Tag).
				OnClick(func() { a.choose(w) }).
				ContextMenu(func(m *ui.Menu) {
					m.Item("開く").OnClick(func() { a.choose(w) })
					a.pinMenuItem(m, Pin{Kind: PlaceTag, ID: t.Tag})
				}).
				Children(func() {
					if t.Depth == 0 {
						ui.Text("# "+t.Tag).Style(s.FontSize(fsBody), s.FontWeight(s.Bold), s.TextColor(cInk), s.MinWidth(0), s.Shrink(1), oneLine)
					} else {
						ui.Text(t.Tag[strings.LastIndexByte(t.Tag, '/')+1:]).Style(s.FontSize(fsControl), s.TextColor(cInk2), s.MinWidth(0), s.Shrink(1), oneLine)
					}
					ui.Box().Style(s.Grow(1), s.MinWidth(12), s.Height(1), s.Background(cLine))
					ui.Text(countText(t.Count)).Style(s.FontSize(fsMeta), s.TextColor(cMuted), s.NoShrink(true))
				})
		}
	})
}
