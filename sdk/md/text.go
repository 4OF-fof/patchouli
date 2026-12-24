package md

import (
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/egoist/mygo/ui/editor"
	"github.com/egoist/mygo/ui/markdown/parser"
)

// エディタの文字の種類は数が決まっているので、本文の太字の斜体と太字のリンクには、コードのための種類を借りる。
// コードの中のこの 2 つは文字列の種類に寄せる。
const (
	tokenStrongEm   = editor.TokenRegexp
	tokenStrongLink = editor.TokenEscape
)

// 行の頭の字下げの幅。
const (
	quoteStep = 18
	itemStep  = 24
)

// Text は Markdown の本文を、記号を隠して読んだときの形で出すための範囲に読み分けたもの。位置はどれも本文のバイト位置。
// 同じノートを出している画面どうしで共有し、エディタの Highlighter も兼ねる。
type Text struct {
	look *Look
	buf  *editor.Buffer
	doc  *parser.Document
	// broken はリンクが切れているか。nil なら調べない
	broken func(dest string) bool
	// editors は出している画面
	editors []*Editor
	// remote は外で変わった分を入れた直後の本文の版。このときは画面をカーソルまで送らない
	remote uint64

	src string
	// fed は doc に読ませた本文。数式にしない記号を、同じ長さの別の文字に置き換えてある
	fed     string
	version uint64
	stale   bool

	starts []int
	// owner は行ごとの、いちばん内側の引用か箇条書きの項目の番号。なければ 0
	owner []int
	// nth は箇条書きごとの、次の項目の番号。pads は項目ごとの、続きの行で字下げになる幅
	nth, pads map[int]int
	// dashes は書き始めの箇条書きの行
	dashes map[int]bool

	spans  []span
	hides  []hide
	leads  []lead
	insets []inset
	styles []editor.LineStyle
	codes  []codeSpan
	inline [][2]int
	// rules は区切り線の行の、始まりと終わり
	rules   [][2]int
	links   []link
	formats []format
	heads   []Head
	maths   []formula
}

// formula は文中の数式。1 行に収まっているものだけを集める。
type formula struct {
	line, start, end int
	tex              string
}

// format は文中の書式。mark は前後を囲む記号で、太字と斜体は * で数える。
type format struct {
	start, end int
	mark       string
}

// span は文字の見た目。前から順に並び、重ならない。
type span struct {
	start, end int
	kind       editor.TokenKind
}

// hide は隠す記号。from から to にカーソルが触れたら元の文字を見せる。
type hide struct{ start, end, from, to int }

type leadKind int

const (
	leadPlain leadKind = iota
	leadBullet
	leadNumber
	leadTask
)

// lead は行の頭の、引用の > と箇条書きの印と字下げ。start から end までを隠して width だけ空け、そこに印を描く。
type lead struct {
	line, start, end int
	width            float32
	// bars は引用の線の左端
	bars []float32
	kind leadKind
	// mark は印の始まり。番号とチェックリストの印は、mark から markEnd にカーソルが触れたら元の文字を見せ、その手前の outer だけを空ける
	mark, markEnd int
	outer         float32
	number        string
	// box はチェックリストの [ の位置
	box  int
	done bool
}

// inset は描いたもので置き換える行。from から to にカーソルが触れたら元の文字を見せる。
type inset struct {
	first, last, from, to int
	// table は表の Markdown で、figure は src を描く数式か図。どちらもなければ埋め込み
	table  string
	figure figureKind
	src    string
	// body は数式か図の、元の文字の終わり
	body int
	pics []Pic
	// alone は行に埋め込みだけがあるか。ほかの文字と同じ行なら、行を残して下に描く
	alone bool
}

// Pic は埋め込み。
type Pic struct{ Dest, Alt string }

type codeSpan struct {
	first, last, from, to int
	lang                  string
	fenced, open          bool
	// figure は描いたもので置き換えるか
	figure bool
}

type link struct {
	start, end int
	dest       string
}

// Text は buf の本文を読み分けるものを作る。同じ本文を出す画面には、同じものを渡す。
func (st *Set) Text(buf *editor.Buffer, broken func(dest string) bool) *Text {
	t := &Text{look: st.look, buf: buf, doc: parser.New(Syntax), broken: broken, stale: true}
	buf.SetLanguage(t.language())
	return t
}

// EditRemote は外で変わった分を本文に入れる。出している画面は、見ている行を動かさない。
func (t *Text) EditRemote(edits ...editor.Edit) {
	for _, e := range t.editors {
		e.hold(edits)
	}
	t.buf.EditRemote(edits...)
	t.remote = t.buf.Version()
}

func (t *Text) language() *editor.Language {
	return &editor.Language{Name: "note", Tokenizer: editor.HighlighterFunc(func(editor.Snapshot, func()) editor.Highlighter { return t })}
}

// relink はリンク切れかどうかが変わったときに、見た目を付け直す。
func (t *Text) relink() {
	t.stale = true
	t.buf.SetLanguage(t.language())
}

// Links は本文の中のリンクと埋め込みの行き先。
func (t *Text) Links() []string {
	t.read()
	out := make([]string, len(t.links))
	for i, l := range t.links {
		out[i] = l.dest
	}
	return out
}

func (t *Text) read() {
	v := t.buf.Version()
	if !t.stale && v == t.version {
		return
	}
	t.stale, t.version = false, v
	t.feed(t.buf.String())
	t.starts = append(t.starts[:0], 0)
	for i := 0; ; {
		n := strings.IndexByte(t.src[i:], '\n')
		if n < 0 {
			break
		}
		i += n + 1
		t.starts = append(t.starts, i)
	}
	t.owner = slices.Grow(t.owner[:0], len(t.starts))[:len(t.starts)]
	clear(t.owner)
	t.nth, t.pads, t.dashes = map[int]int{}, map[int]int{}, map[int]bool{}
	t.spans, t.hides, t.leads, t.insets = t.spans[:0], t.hides[:0], t.leads[:0], t.insets[:0]
	t.styles, t.codes, t.inline, t.rules, t.links, t.formats = nil, t.codes[:0], t.inline[:0], t.rules[:0], t.links[:0], t.formats[:0]
	t.maths, t.heads = t.maths[:0], t.heads[:0]
	for i := 1; i < t.doc.Len(); {
		i = t.block(i)
	}
	for k := range t.owner {
		t.lead(k)
	}
	for _, c := range t.codes {
		t.code(c)
	}
	for i := range t.insets {
		if in := &t.insets[i]; len(in.pics) == 0 && in.figure == figureNone {
			in.table = t.inner(in.first, in.last)
		}
	}
	slices.SortFunc(t.spans, func(a, b span) int { return a.start - b.start })
}

// feed は本文を読み、数式にしない記号を置き換えて読み直す。
func (t *Text) feed(src string) {
	t.src = src
	t.sync(src)
	for {
		at := notMath(t.doc)
		if len(at) == 0 {
			return
		}
		for _, i := range at {
			mask := maskSame[t.fed[i:i+2]]
			t.doc.Edit(i, i+2, mask)
			t.fed = t.fed[:i] + mask + t.fed[i+2:]
		}
	}
}

// sync は前に読ませた本文と違う所だけを読み直す。
func (t *Text) sync(src string) {
	old := t.fed
	t.fed = src
	a := 0
	for a < len(old) && a < len(src) && old[a] == src[a] {
		a++
	}
	if a == len(old) && a == len(src) {
		return
	}
	for a > 0 && (a < len(old) && !utf8.RuneStart(old[a]) || a < len(src) && !utf8.RuneStart(src[a])) {
		a--
	}
	b := 0
	for b < len(old)-a && b < len(src)-a && old[len(old)-1-b] == src[len(src)-1-b] {
		b++
	}
	for b > 0 && !utf8.RuneStart(src[len(src)-b]) {
		b--
	}
	t.doc.Edit(a, len(old)-b, src[a:len(src)-b])
}

func (t *Text) lineOf(off int) int {
	return sort.Search(len(t.starts), func(i int) bool { return t.starts[i] > off }) - 1
}

// lineEnd は行の終わり。改行は含まない。
func (t *Text) lineEnd(line int) int {
	if line+1 < len(t.starts) {
		return t.starts[line+1] - 1
	}
	return len(t.src)
}

// leadAt は行の頭の印。なければ nil。
func (t *Text) leadAt(line int) *lead {
	i := sort.Search(len(t.leads), func(i int) bool { return t.leads[i].line >= line })
	if i < len(t.leads) && t.leads[i].line == line {
		return &t.leads[i]
	}
	return nil
}

// fontOf は行の文字。
func (t *Text) fontOf(line int) editor.Font {
	if k := sort.Search(len(t.styles), func(k int) bool { return t.styles[k].Line >= line }); k < len(t.styles) && t.styles[k].Line == line {
		return t.styles[k].Font
	}
	return t.look.Text
}

// content は行の、頭の印のあとの位置。
func (t *Text) content(line int) int {
	if ld := t.leadAt(line); ld != nil {
		return ld.end
	}
	return t.starts[line]
}

// inner は first から last までの行の、頭の印を除いた文字。
func (t *Text) inner(first, last int) string {
	var b strings.Builder
	for k := first; k <= last; k++ {
		b.WriteString(t.src[t.content(k):t.lineEnd(k)])
		b.WriteByte('\n')
	}
	return b.String()
}

// codeAt は off がコードブロックの中か。
func (t *Text) codeAt(off int) bool {
	t.read()
	i := sort.Search(len(t.codes), func(i int) bool { return t.codes[i].to >= off })
	return i < len(t.codes) && t.codes[i].from <= off
}

// linkAt は off にあるリンクか埋め込み。
func (t *Text) linkAt(off int) (link, bool) {
	t.read()
	for _, l := range t.links {
		if l.start <= off && off <= l.end {
			return l, true
		}
	}
	return link{}, false
}

// block は i 番目のかたまりの書式を集め、次に読む番号を返す。
func (t *Text) block(i int) int {
	b := t.doc.Block(i)
	first, last := t.lineOf(b.Start), t.lineOf(max(b.Start, b.End-1))
	from, to := b.Start, t.lineEnd(last)
	switch b.Kind {
	case parser.Quote, parser.Item:
		for k := first; k <= last; k++ {
			t.owner[k] = i
		}
		// まだ何も書いていない続きの行は範囲に入らないので足す
		for k := last + 1; k < len(t.starts); k++ {
			line := t.src[t.starts[k]:t.lineEnd(k)]
			quoted := strings.Contains(line, ">")
			if line == "" || strings.Trim(line, " \t>") != "" || quoted != (b.Kind == parser.Quote) {
				break
			}
			t.owner[k] = i
		}
	case parser.Heading:
		t.heading(i, b, first, last)
	case parser.Paragraph:
		t.inlines(i, textLook{})
		t.pictures(i, first, last)
	case parser.ThematicBreak:
		t.mark(from, to)
		t.hide(from, to, from, to)
		t.rules = append(t.rules, [2]int{from, to})
	case parser.CodeBlock:
		t.codes = append(t.codes, codeSpan{first: first, last: last, from: from, to: to, lang: b.Language(), fenced: b.Fenced, open: b.Open})
		if kind := figureOf(b.Language()); b.Fenced && kind != figureNone {
			body := to
			if !b.Open && last > first {
				body = t.starts[last] - 1
			}
			t.drawn(i, first, last, body, kind)
		}
		t.monospace(first, last)
	case parser.MathBlock:
		t.codes = append(t.codes, codeSpan{first: first, last: last, from: from, to: to})
		body := from + len(strings.TrimRight(t.src[from:to], " \t")) - 2
		t.mark(from, from+2)
		t.mark(body, body+2)
		if last > first && strings.Trim(t.src[t.starts[last]:body], " \t>") == "" {
			body = t.starts[last] - 1
		}
		t.drawn(i, first, last, body, figureMath)
		t.monospace(first, last)
	case parser.Table:
		t.insets = append(t.insets, inset{first: first, last: last, from: t.starts[first], to: to})
		for k := first; k <= last; k++ {
			t.styles = append(t.styles, editor.LineStyle{Line: k, Font: t.look.Mono})
		}
		t.tableLinks(i, b.Next)
		return b.Next
	}
	return i + 1
}

// monospace は first から last までの行をコードの文字にする。
func (t *Text) monospace(first, last int) {
	for k := first; k <= last; k++ {
		t.styles = append(t.styles, editor.LineStyle{Line: k, Font: t.look.Mono, LineHeight: monoLeading})
	}
}

// drawn は i 番目のかたまりを、描いた数式か図で置き換える。中身がなければ元の文字のままにする。
func (t *Text) drawn(i, first, last, body int, kind figureKind) {
	src := strings.TrimSpace(t.doc.Lines(i))
	if src == "" {
		return
	}
	t.codes[len(t.codes)-1].figure = true
	t.insets = append(t.insets, inset{first: first, last: last, from: t.starts[first], to: t.lineEnd(last), figure: kind, src: src, body: body})
}

// tableLinks は表の中のリンクを集める。表は描いたもので置き換えるので、見た目は付けない。
func (t *Text) tableLinks(from, to int) {
	for i := from; i < to; i++ {
		for _, n := range t.doc.Inlines(i) {
			if n.Kind == parser.Link || n.Kind == parser.Image {
				t.links = append(t.links, link{n.Start, n.End, n.Dest})
			}
		}
	}
}

func (t *Text) heading(i int, b *parser.Block, first, last int) {
	from, to := b.Start, t.lineEnd(last)
	open := to - len(strings.TrimLeft(t.src[from:to], "#"))
	ruled := open == from || open < to && t.src[open] != ' ' && t.src[open] != '\t'
	if ruled {
		// 下線の行は見出しの範囲に入っていない
		last = min(last+1, len(t.starts)-1)
		to = t.lineEnd(last)
		if strings.Trim(t.src[t.starts[last]:to], " \t>") == "-" {
			// 段落の次の行の - だけの行は下線の見出しとも読めるが、書き始めの箇条書きとして扱う
			t.inlines(i, textLook{})
			t.dashes[last], t.owner[last] = true, t.owner[first]
			return
		}
	}
	if name := parser.PlainText(t.doc.Inlines(i)); name != "" {
		t.heads = append(t.heads, Head{Level: b.Level, At: from, Line: first, Name: name})
	}
	for k := first; k <= last; k++ {
		t.styles = append(t.styles, editor.LineStyle{Line: k, Font: t.look.Headings[b.Level-1], LineHeight: 1.6})
	}
	end := t.inlines(i, textLook{head: true})
	if ruled {
		// 下線は改行まで隠すと、行ごと消える
		t.mark(t.starts[last], to)
		t.hide(t.starts[last], min(to+1, len(t.src)), from, to)
		return
	}
	for open < to && (t.src[open] == ' ' || t.src[open] == '\t') {
		open++
	}
	t.mark(from, open)
	t.hide(from, open, from, to)
	if end = max(end, open); end < to {
		t.mark(end, to)
		t.hide(end, to, from, to)
	}
}

// lead は k 番目の行の頭から、引用の > と箇条書きの印と字下げを外側から順に読む。
func (t *Text) lead(k int) {
	if t.owner[k] == 0 && !t.dashes[k] {
		return
	}
	var chain []int
	for p := t.owner[k]; p > 0; p = t.doc.Block(p).Parent {
		if kind := t.doc.Block(p).Kind; kind == parser.Quote || kind == parser.Item {
			chain = append(chain, p)
		}
	}
	slices.Reverse(chain)
	start, stop := t.starts[k], t.lineEnd(k)
	ld := lead{line: k, start: start, end: start}
	for _, c := range chain {
		b := t.doc.Block(c)
		at := ld.end
		p := at
		if b.Kind == parser.Quote {
			for p < stop && t.src[p] == ' ' {
				p++
			}
			if p == stop || t.src[p] != '>' {
				break
			}
			if p++; p < stop && t.src[p] == ' ' {
				p++
			}
			ld.bars = append(ld.bars, ld.width)
			ld.width += quoteStep
			ld.end = p
			continue
		}
		if b.Start < start {
			col := 0
			for p < stop && col < t.pads[c] && (t.src[p] == ' ' || t.src[p] == '\t') {
				col++
				if t.src[p] == '\t' {
					col += 3
				}
				p++
			}
			if p == at {
				break
			}
			ld.width += itemStep
			ld.end = p
			continue
		}
		nth := t.nth[b.Parent]
		t.nth[b.Parent]++
		mark := max(b.Start, at)
		p = mark
		for p < stop && t.src[p] != ' ' && t.src[p] != '\t' {
			p++
		}
		t.pads[c] = p - at + 1
		if p == stop {
			break
		}
		word := p
		for p < stop && p < word+4 && t.src[p] == ' ' {
			p++
		}
		if p == word || p < stop && t.src[p] == ' ' {
			p = word + 1
		}
		t.pads[c] = p - at
		ld.mark, ld.markEnd, ld.outer = mark, word, ld.width
		ld.kind = leadBullet
		if list := t.doc.Block(b.Parent); list.Ordered {
			ld.kind, ld.number = leadNumber, strconv.Itoa(list.Number+nth)+string(list.Marker)
		}
		// 文字のないチェックリストは、ただの箇条書きとして読まれる
		box := strings.TrimRight(t.src[p:stop], " ")
		if b.Task != parser.NoTask && p+3 <= stop || box == "[ ]" || strings.EqualFold(box, "[x]") {
			ld.kind, ld.box, ld.done = leadTask, p, t.src[p+1] != ' '
			ld.markEnd = p + 3
			if p += 3; p < stop && t.src[p] == ' ' {
				p++
			}
		}
		ld.width += itemStep
		ld.end = p
	}
	if t.dashes[k] {
		if mark := ld.end + strings.IndexByte(t.src[ld.end:stop], '-'); mark >= ld.end && mark+1 < stop {
			ld.kind, ld.mark, ld.markEnd, ld.outer = leadBullet, mark, mark+1, ld.width
			ld.width += itemStep
			ld.end = mark + 2
		}
	}
	if ld.end == ld.start {
		return
	}
	if ld.kind == leadNumber || ld.kind == leadTask {
		t.mark(ld.mark, ld.end)
	}
	t.leads = append(t.leads, ld)
}

func (t *Text) code(c codeSpan) {
	top, bottom := c.first, c.last
	if c.fenced {
		t.fence(c, top)
		top++
		if !c.open && c.last > c.first {
			t.fence(c, bottom)
			bottom--
		}
	}
	lang := editor.LanguageNamed(c.lang)
	if lang == nil || lang.Tokenizer == nil {
		return
	}
	var state uint64
	for k := top; k <= bottom; k++ {
		at := t.content(k)
		var tokens []editor.Token
		tokens, state = lang.Tokenizer.Tokenize(t.src[at:t.lineEnd(k)], state, nil)
		from := at
		for _, tok := range tokens {
			kind := tok.Kind
			if kind == tokenStrongEm || kind == tokenStrongLink {
				kind = editor.TokenString
			}
			t.span(from, at+tok.End, kind)
			from = at + tok.End
		}
	}
}

// fence はコードブロックの囲みの行。行は残して余白にする。
func (t *Text) fence(c codeSpan, line int) {
	at, end := t.content(line), t.lineEnd(line)
	t.mark(at, end)
	t.hide(at, end, c.from, c.to)
}

func (t *Text) span(start, end int, kind editor.TokenKind) {
	if start < end {
		t.spans = append(t.spans, span{start, end, kind})
	}
}

func (t *Text) mark(start, end int) { t.span(start, end, editor.TokenPunctuation) }

func (t *Text) hide(start, end, from, to int) {
	if start < end {
		t.hides = append(t.hides, hide{start, end, from, to})
	}
}

// pictures は段落の埋め込みを行ごとに集める。
func (t *Text) pictures(i, first, last int) {
	in := t.doc.Inlines(i)
	if !slices.ContainsFunc(in, func(n parser.Inline) bool { return n.Kind == parser.Image }) {
		return
	}
	for line := first; line <= last; line++ {
		start, end := t.starts[line], t.lineEnd(line)
		inset := inset{first: line, last: line, from: start, to: end, alone: !t.itemLine(line)}
		for j := 0; j < len(in); j = in[j].Next {
			n := in[j]
			if n.End <= start || n.Start >= end {
				continue
			}
			if n.Kind == parser.Image {
				inset.pics = append(inset.pics, Pic{n.Dest, parser.PlainText(in[j+1 : n.Next])})
			} else if strings.TrimSpace(t.src[max(n.Start, start):min(n.End, end)]) != "" {
				inset.alone = false
			}
		}
		if len(inset.pics) > 0 {
			t.insets = append(t.insets, inset)
		}
	}
}

// itemLine は line が箇条書きの印のある行か。
func (t *Text) itemLine(line int) bool {
	for p := t.owner[line]; p > 0; p = t.doc.Block(p).Parent {
		if b := t.doc.Block(p); b.Kind == parser.Item && b.Start >= t.starts[line] {
			return true
		}
	}
	return false
}

// Head は見出し。At は本文での始まりで、Line はその行。
type Head struct {
	Level, At, Line int
	Name            string
}

// Heads は text の見出し。
func Heads(text string) []Head {
	doc := parser.New(parser.Default | Syntax)
	doc.Set(text)
	var out []Head
	for i := 1; i < doc.Len(); i++ {
		if b := doc.Block(i); b.Kind == parser.Heading {
			if name := parser.PlainText(doc.Inlines(i)); name != "" {
				out = append(out, Head{Level: b.Level, At: b.Start, Line: strings.Count(text[:b.Start], "\n"), Name: name})
			}
		}
	}
	return out
}

// textLook は文中の書式の重なり。
type textLook struct{ head, strong, em, deleted, link, broken bool }

func (l textLook) kind() editor.TokenKind {
	switch {
	case l.broken:
		return editor.TokenInvalid
	case l.link && l.strong:
		return tokenStrongLink
	case l.link:
		return editor.TokenLink
	case l.deleted:
		return editor.TokenDeleted
	case l.strong && l.em:
		return tokenStrongEm
	case l.strong:
		return editor.TokenStrong
	case l.em:
		return editor.TokenEmphasis
	case l.head:
		return editor.TokenHeading
	}
	return editor.TokenText
}

// inlines は i 番目のかたまりの文中の書式を集め、最後の文字の終わりを返す。
func (t *Text) inlines(i int, base textLook) int {
	in := t.doc.Inlines(i)
	last := 0
	var walk func(from, to int, look textLook)
	walk = func(from, to int, look textLook) {
		for j := from; j < to; j = in[j].Next {
			n := in[j]
			last = max(last, n.End)
			inner := look
			switch n.Kind {
			case parser.Text:
				t.plain(n.Start, n.End, look.kind())
				continue
			case parser.Code:
				t.inlineCode(n)
				continue
			case parser.Math:
				t.math(n)
				continue
			case parser.Emphasis:
				inner.em = true
				t.formats = append(t.formats, format{n.Start, n.End, "*"})
			case parser.Strong:
				inner.strong = true
				t.formats = append(t.formats, format{n.Start, n.End, "**"})
			case parser.Strikethrough:
				inner.deleted = true
				t.formats = append(t.formats, format{n.Start, n.End, "~~"})
			case parser.Link, parser.Image:
				inner.link = true
				inner.broken = t.broken != nil && t.broken(n.Dest)
				t.links = append(t.links, link{n.Start, n.End, n.Dest})
			default:
				continue
			}
			open, shut := n.End, n.End
			if j+1 < n.Next {
				open = in[j+1].Start
				for k := j + 1; k < n.Next; k = in[k].Next {
					shut = in[k].End
				}
			}
			t.mark(n.Start, open)
			t.hide(n.Start, open, n.Start, n.End)
			walk(j+1, n.Next, inner)
			t.mark(shut, n.End)
			t.hide(shut, n.End, n.Start, n.End)
		}
	}
	walk(0, len(in), base)
	return last
}

func (t *Text) math(n parser.Inline) {
	k := 1
	if t.src[n.Start+1] == '$' {
		k = 2
	}
	t.mark(n.Start, n.Start+k)
	t.span(n.Start+k, n.End-k, editor.TokenCode)
	t.mark(n.End-k, n.End)
	if line := t.lineOf(n.Start); n.End <= t.lineEnd(line) {
		t.maths = append(t.maths, formula{line: line, start: n.Start, end: n.End, tex: strings.TrimSpace(n.Text)})
	}
}

func (t *Text) inlineCode(n parser.Inline) {
	k := 0
	for n.Start+k < n.End && t.src[n.Start+k] == '`' {
		k++
	}
	if n.Start+2*k >= n.End {
		return
	}
	t.mark(n.Start, n.Start+k)
	t.span(n.Start+k, n.End-k, editor.TokenCode)
	t.mark(n.End-k, n.End)
	t.hide(n.Start, n.Start+k, n.Start, n.End)
	t.hide(n.End-k, n.End, n.Start, n.End)
	t.inline = append(t.inline, [2]int{n.Start, n.End})
	if k == 1 {
		t.formats = append(t.formats, format{n.Start, n.End, "`"})
	}
}

// formatAt は from から to までを囲んでいる、mark の書式。
func (t *Text) formatAt(from, to int, mark string) (format, bool) {
	t.read()
	for _, f := range t.formats {
		if f.mark == mark && f.start <= from && to <= f.end {
			return f, true
		}
	}
	return format{}, false
}

const escapable = "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~"

// plain は書式のない文字。記号を打ち消す \ を隠す。
func (t *Text) plain(start, end int, kind editor.TokenKind) {
	at := start
	for k := start; k+1 < end; k++ {
		if t.src[k] == '\\' && strings.IndexByte(escapable, t.src[k+1]) >= 0 {
			t.span(at, k, kind)
			t.mark(k, k+1)
			t.hide(k, k+1, k, k+2)
			k++
			at = k
		}
	}
	t.span(at, end, kind)
}

// 以下は editor.Highlighter。

func (t *Text) Edit(_, _ editor.Snapshot, _ []editor.Change) {}

func (t *Text) Highlight(int, time.Duration) bool { t.read(); return true }

func (t *Text) Tokens(i int, text string, dst []editor.Token) ([]editor.Token, bool) {
	t.read()
	if i >= len(t.starts) {
		return dst, true
	}
	at := t.starts[i]
	end := at + len(text)
	pos := at
	for k := sort.Search(len(t.spans), func(k int) bool { return t.spans[k].end > at }); k < len(t.spans) && t.spans[k].start < end; k++ {
		sp := t.spans[k]
		if sp.end <= pos {
			continue
		}
		if sp.start > pos {
			dst = append(dst, editor.Token{End: sp.start - at, Kind: editor.TokenText})
		}
		pos = min(sp.end, end)
		dst = append(dst, editor.Token{End: pos - at, Kind: sp.kind})
	}
	if pos < end {
		dst = append(dst, editor.Token{End: len(text), Kind: editor.TokenText})
	}
	return dst, true
}
