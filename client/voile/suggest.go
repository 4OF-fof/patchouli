package main

import (
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"golang.org/x/text/unicode/norm"
)

// typing は検索欄の語。at は語の始まりまでの文字数で、mark は種類を絞る記号。記号がなければ空。
type typing struct {
	at         int
	mark, text string
}

// queryToken はコアの語の区切り方と同じ。1 組目は引用符の前の記号、2 組目は引用符の中、3 組目は閉じる引用符。
var queryToken = regexp.MustCompile(`([^\s\p{Z}]?)"([^"]*)("?)|[^\s\p{Z}]+`)

var queryMarks = map[string]string{"#": fieldTag, "@": fieldFolder, ".": fieldKind}

// suggestFields は候補を並べる順の段
var suggestFields = []string{"#", "@", "."}

// wordsOf は検索欄の文字を語に分ける。open は最後の語を打っている途中か。
func wordsOf(q string) (words []typing, open bool) {
	src := strings.Map(func(r rune) rune {
		if strings.ContainsRune("“”„＂", r) {
			return '"'
		}
		return r
	}, q)
	for _, m := range queryToken.FindAllStringSubmatchIndex(src, -1) {
		whole := src[m[0]:m[1]]
		quoted := m[4] >= 0
		t := typing{at: utf8.RuneCountInString(src[:m[0]])}
		head, size := utf8.DecodeRuneInString(whole)
		if quoted {
			head, size = utf8.DecodeRuneInString(src[m[2]:m[3]])
		}
		mark := norm.NFKC.String(string(head))
		if _, known := queryMarks[mark]; size > 0 && (known || mark == "-") {
			t.mark = mark
		}
		switch {
		case quoted:
			t.text = src[m[4]:m[5]]
		case t.mark != "":
			t.text = whole[size:]
		default:
			t.text = whole
		}
		words, open = append(words, t), m[1] == len(src)
	}
	return words, open
}

// typingOf は検索欄で打っている途中の語。語を打ち終えて空白があれば ok は false。
func typingOf(q string) (t typing, ok bool) {
	words, open := wordsOf(q)
	if !open {
		return t, false
	}
	t = words[len(words)-1]
	return t, t.mark != "" || strings.TrimSpace(t.text) != ""
}

// plainWords は検索欄の文字が、記号の付いた語のない文か。
func plainWords(q string) bool {
	words, _ := wordsOf(q)
	return slices.ContainsFunc(words, func(t typing) bool { return strings.TrimSpace(t.text) != "" }) &&
		!slices.ContainsFunc(words, func(t typing) bool { return t.mark != "" })
}

// foldedSpan は label の中で text に当たるところの範囲（バイト）。大文字と小文字、ひらがなとカタカナ、全角と半角は区別しない。
func foldedSpan(label, text string) (from, to int, ok bool) {
	text = strings.ToLower(foldKana(text))
	if text == "" {
		return 0, 0, false
	}
	var folded strings.Builder
	var starts, ends []int
	for i, r := range label {
		for range folded.Len() - len(starts) {
			starts, ends = append(starts, i), append(ends, i)
		}
		f := strings.ToLower(foldKana(string(r)))
		folded.WriteString(f)
		for range len(f) {
			starts, ends = append(starts, i), append(ends, i+utf8.RuneLen(r))
		}
	}
	at := strings.Index(folded.String(), text)
	if at < 0 {
		return 0, 0, false
	}
	return starts[at], ends[at+len(text)-1], true
}

// candidate は検索欄の下に出す候補。value は field の段のコアの値。
type candidate struct {
	field, value, label string
	n                   int
}

// suggest は検索欄の下の候補。選ぶと絞り込むか、そのページを開く。
type suggest struct {
	a    *App
	open *ui.Signal[bool]
	list *ui.Signal[[]candidate]
	// near はいちばん下に AI 検索の行を出すか。番号は候補の続き
	near *ui.Signal[bool]
	// at は選んでいる行の番号。どれも選んでいなければ -1
	at *ui.Signal[int]
	// of は list を求めた語
	of *ui.Signal[typing]
	// asked は候補を求めた回数。答えが前後したときに古いほうを捨てるのに使う
	asked  int
	cancel func()
	// put は候補を選んで入れ替えた検索の語。同じ語のあいだは候補を出さない。入れ替えていなければ nil
	put *string
}

func (a *App) newSuggest() *suggest {
	return &suggest{
		a:      a,
		open:   ui.NewSignal(false),
		list:   ui.NewSignalFunc[[]candidate](nil, slices.Equal),
		near:   ui.NewSignal(false),
		at:     ui.NewSignal(-1),
		of:     ui.NewSignal(typing{}),
		cancel: func() {},
	}
}

func (g *suggest) close() {
	g.asked++
	g.cancel()
	g.open.Set(false)
}

// ask は打っている語の候補を求める。wait は打つ手が止まるのを待つ時間。
func (g *suggest) ask(wait time.Duration) {
	a := g.a
	w := a.where.Peek()
	l := a.lib(w.Lib)
	t, ok := typingOf(a.query.Peek())
	ok = ok && t.mark != "-"
	near := plainWords(a.query.Peek())
	if !ok && !near || l == nil || !l.Loaded.Peek() || l.Info.Peek().Locked || w.Kind == PlaceTrash {
		g.close()
		return
	}
	g.cancel()
	g.asked++
	n := g.asked
	g.cancel = a.ctx.After(wait, func() {
		if !ok {
			g.take(l, t, nil, near)
			return
		}
		go func() {
			list, err := a.candidates(l.ID, t)
			a.post(func() {
				if n != g.asked || err != nil {
					return
				}
				g.take(l, t, list, near)
			})
		}()
	})
}

func (g *suggest) take(l *Lib, t typing, list []candidate, near bool) {
	for i, c := range list {
		if c.field == fieldTag {
			list[i].n = l.tagN[c.value]
		}
	}
	g.of.Set(t)
	g.list.Set(list)
	g.near.Set(near)
	g.at.Set(min(len(list), 1) - 1)
	g.open.Set(g.rows() > 0)
}

// rows は選べる行の数。
func (g *suggest) rows() int {
	n := len(g.list.Get())
	if g.near.Get() {
		n++
	}
	return n
}

// candidates は語 t の候補をコアに問い合わせる。記号がなければ、タグ・フォルダ・種類を順に並べる。
func (a *App) candidates(lib string, t typing) ([]candidate, error) {
	text := strings.ReplaceAll(t.text, `"`, "")
	marks := suggestFields
	if t.mark != "" {
		marks = []string{t.mark}
	}
	var out []candidate
	for _, mark := range marks {
		var found []struct {
			Filter struct {
				Tag   string `json:"tag"`
				Place struct {
					Folder string `json:"folder"`
				} `json:"place"`
			} `json:"filter"`
			Label string `json:"label"`
			Sub   string `json:"sub"`
			N     int    `json:"n"`
		}
		if err := a.call("items.candidates", map[string]any{"library": lib, "typing": mark + `"` + text + `"`}, &found); err != nil {
			return nil, err
		}
		for _, f := range found {
			c := candidate{field: queryMarks[mark], label: f.Label, n: f.N}
			switch c.field {
			case fieldTag:
				c.value = f.Filter.Tag
			case fieldFolder:
				c.value = f.Filter.Place.Folder
			case fieldKind:
				c.value = f.Sub
				c.label = valueLabel(fieldKind, f.Sub, nil)
			}
			out = append(out, c)
		}
	}
	return out, nil
}

// pick は i 番目の候補で絞り込む。open なら、そのタグかフォルダのページを開く。
func (g *suggest) pick(i int, open bool) {
	a := g.a
	list := g.list.Peek()
	now, _ := typingOf(a.query.Peek())
	w := a.where.Peek()
	l := a.lib(w.Lib)
	if i < 0 || i >= len(list) || now != g.of.Peek() || l == nil {
		return
	}
	c := list[i]
	g.close()
	if open && c.field != fieldKind {
		to := Where{Lib: w.Lib, Kind: PlaceTag, ID: c.value}
		if c.field == fieldFolder {
			to.Kind = PlaceFolder
		}
		if to == w {
			a.query.Set("")
		}
		a.choose(to)
		return
	}
	if a.facetsFixed() {
		return
	}
	q := []rune(a.query.Peek())
	rest := strings.TrimSpace(string(q[:min(g.of.Peek().at, len(q))]))
	if w.Kind.isIndex() {
		a.choose(Where{Lib: w.Lib, Kind: PlaceAll})
	}
	g.put = &rest
	a.query.Set(rest)
	x, _ := facetOf(c.field)
	if f := ui.Untrack(a.filterNow); !slices.Contains(f.values(x), c.value) {
		a.toggleFacet(x, c.value)
	}
	a.filterOpen.Set(true)
}

// key は検索欄のキーを受ける。
func (g *suggest) key(k ui.TextKey) bool {
	if !g.open.Peek() {
		if k.Key == ui.KeyDown && k.Mods == 0 {
			g.ask(0)
			return true
		}
		return false
	}
	move := func(d int) bool {
		if n := ui.Untrack(g.rows); n > 0 {
			at := g.at.Peek()
			if at < 0 && d < 0 {
				at = n
			}
			g.at.Set((at + d + n) % n)
		}
		return true
	}
	switch {
	case k.Key == ui.KeyDown && k.Mods == 0:
		return move(1)
	case k.Key == ui.KeyUp && k.Mods == 0:
		return move(-1)
	case k.Key == ui.KeyEnter && k.Mods&^ui.Cmd == 0:
		g.run(g.at.Peek(), k.Mods&ui.Cmd != 0)
		return true
	}
	return false
}

// run は i 番目の行を選んだときの動き。どれも選んでいなければ閉じる。
func (g *suggest) run(i int, open bool) {
	switch {
	case i < 0:
		g.close()
	case i < len(g.list.Peek()):
		g.pick(i, open)
	case plainWords(g.a.query.Peek()):
		g.close()
		g.a.searchNear()
	}
}

var (
	floatPanel = s.Of(s.Background(cPaper), s.BorderWidth(1), s.BorderColor(cLineStrong), s.Radius(8),
		s.Shadow(s.BoxShadow{Y: 6, Blur: 24, Color: s.RGBA(0, 0, 0, 0.16)}))
	suggestBox  = s.Of(floatPanel, s.Width(312), s.Padding(5), popupIn(ui.SideBottom))
	suggestHead = s.Of(tagHead, s.Padding(0, 8))
	suggestFoot = s.Of(rowC, s.NoShrink(true), s.Gap(12), s.Height(26), s.Padding(0, 8), s.FontSize(fsTiny), s.TextColor(cMuted))
	suggestLine = s.Of(s.Height(1), s.NoShrink(true), s.Margin(4, 8), s.Background(cLine))
)

const suggestListH = 400

// attach は検索欄 in に候補を付ける。
func (g *suggest) attach(in *ui.TextInputElement) {
	a := g.a
	in.OnTextKey(g.key)
	// 検索欄の部品は OnTextKey より先に Esc を受けて語を消すので、候補を閉じる Esc だけはその前に受ける
	in.OnKey(func(k ui.KeyEvent) bool {
		if k.Key != ui.KeyEscape || k.Mods != 0 || !g.open.Peek() {
			return false
		}
		g.close()
		return true
	})
	focused := func() bool { return in.Focused() }
	ui.Watch(focused, func(on, _ bool) {
		if !on {
			g.close()
		}
	})
	ui.Watch(a.query.Get, func(q, prev string) {
		switch {
		case g.put != nil && q == *g.put:
			return
		case ui.Untrack(focused):
			g.ask(100 * time.Millisecond)
		default:
			g.close()
		}
		g.put = nil
	})
	ui.Show(g.open, func() {
		ui.AttachTo(in.Element, ui.Placement{Side: ui.SideBottom, Align: s.End, Offset: 6}, func(panel ui.Element) {
			panel.KeepFocus().Role(ui.RoleListBox).Label("検索候補").Style(suggestBox)
			g.view()
		})
	})
}

func (g *suggest) view() {
	ui.ScrollView().Style(s.MaxHeight(suggestListH)).Children(func() {
		for _, mark := range suggestFields {
			field := queryMarks[mark]
			has := func() bool {
				return slices.ContainsFunc(g.list.Get(), func(c candidate) bool { return c.field == field })
			}
			ui.Show(has, func() {
				ui.Row().Style(suggestHead).Children(func() { ui.Text(fieldLabel(field)) })
				ui.For(func() []candidate {
					return slices.DeleteFunc(slices.Clone(g.list.Get()), func(c candidate) bool { return c.field != field })
				}, func(c candidate) string { return c.value }, g.row)
			})
		}
	})
	found := func() bool { return len(g.list.Get()) > 0 }
	ui.Show(g.near.Get, func() {
		ui.Show(found, func() { ui.Box().Style(suggestLine) })
		g.line(func() int { return len(g.list.Get()) }, "内容が近い項目を AI で検索", func() {
			ui.Icon(icSpark).Style(s.FontSize(15), s.TextColor(cMuted), s.NoShrink(true))
			ui.Row().Style(rowC, s.Grow(1), s.MinWidth(0)).Children(func() {
				ui.Text("内容が「").Style(s.NoShrink(true))
				ui.Text(func() string { return strings.TrimSpace(g.a.query.Get()) }).Style(s.MinWidth(0), s.Shrink(1), oneLine)
				ui.Text("」に近い項目を検索").Style(s.NoShrink(true))
			})
			aiBadge()
		})
	})
	ui.Show(found, func() {
		ui.Box().Style(suggestLine)
		ui.Row().Style(suggestFoot).Children(func() {
			ui.Text("Enter 絞り込み")
			ui.Text("Ctrl Enter 開く")
		})
	})
}

// line は選べる 1 行。index は行の番号。
func (g *suggest) line(index func() int, label string, body func()) {
	on := func() bool { return index() == g.at.Get() }
	row := ui.Row().Style(pickRow, s.When(on, sideRowOn)).Role(ui.RoleOption).Label(label).Checked(on)
	row.OnHover(func(in bool) {
		if in {
			g.at.Set(ui.Untrack(index))
		}
	}).OnClick(func() { g.run(ui.Untrack(index), g.a.ctx.Modifiers()&ui.Cmd != 0) }).Children(body)
	ui.Watch(on, func(on, _ bool) {
		if on {
			row.ScrollIntoView(ui.ScrollIntoViewOptions{NearestContainer: true})
		}
	})
}

func (g *suggest) row(c candidate) {
	icon := icFile
	switch c.field {
	case fieldTag:
		icon = icTag
	case fieldFolder:
		icon = icFolder
	}
	index := func() int {
		return slices.IndexFunc(g.list.Get(), func(o candidate) bool { return o.field == c.field && o.value == c.value })
	}
	g.line(index, c.label, func() {
		ui.Icon(icon).Style(s.FontSize(15), s.TextColor(cMuted), s.NoShrink(true))
		ui.Spans(func() []ui.Span {
			from, to, _ := foldedSpan(c.label, g.of.Get().text)
			spans := []ui.Span{
				{Text: c.label[:from]},
				{Text: c.label[from:to], Style: s.Of(s.FontWeight(s.Bold), s.TextColor(cAccent))},
				{Text: c.label[to:]},
			}
			return slices.DeleteFunc(spans, func(x ui.Span) bool { return x.Text == "" })
		}).Style(s.Grow(1), s.MinWidth(0), oneLine)
		ui.Text(countText(c.n)).Style(sideCount)
	})
}
