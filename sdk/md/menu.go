package md

import (
	"slices"
	"strings"
	"unicode"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/editor"
	"golang.org/x/text/unicode/norm"

	"github.com/4OF-fof/patchouli/sdk/kit"
)

type menuKind int

const (
	menuNone menuKind = iota
	menuSlash
	menuLink
)

// picker はカーソルの下に出す候補の一覧。/ で書式やブロックを、[[ で項目へのリンクを選ぶ。本文に打ち続けた文字で絞り込む。
type picker struct {
	e *Editor
	// open は一覧を出しているか。from は / か [[ の始まりで、embed なら ![[、keyed なら Ctrl / で開いて記号がない
	open  *ui.Signal[menuKind]
	from  int
	embed bool
	keyed bool
	// armed は打った文字で開いてよい一覧
	armed   menuKind
	query   string
	choices *ui.Signal[[]Choice]
	at      *ui.Signal[int]
	spot    *ui.Signal[ui.Rect]
	// gen は検索のたびに増やし、前の検索の答えを捨てる
	gen    int
	cancel func()
}

// Choice は候補。Side は右に添える文字で、Run は選んだときにすること。打った文字を消したあと、カーソルをその位置に置いて呼ぶ。
type Choice struct {
	Key, Label, Side string
	Icon             *ui.SVG
	Run              func()
}

func newPicker(e *Editor) *picker {
	return &picker{e: e, open: ui.NewSignal(menuNone), at: ui.NewSignal(0), spot: ui.NewSignal(ui.Rect{}),
		choices: ui.NewSignalFunc[[]Choice](nil, nil)}
}

func (m *picker) close() {
	m.gen++
	m.query, m.keyed, m.armed = "", false, menuNone
	m.open.Set(menuNone)
	m.choices.Set(nil)
}

// typed は文字を打ったとき。本文に入る前に呼ばれる。
func (m *picker) typed(text string) {
	m.armed = map[string]menuKind{"/": menuSlash, "[": menuLink}[text]
}

// openSlash は / を打たずに開く。
func (m *picker) openSlash() {
	if off, ok := m.e.caret(); ok && !m.e.text.codeAt(off) {
		m.start(menuSlash, off)
		m.keyed = true
		m.search("")
	}
}

func (m *picker) start(kind menuKind, from int) {
	m.close()
	m.from = from
	m.at.Set(0)
	m.open.Set(kind)
	if at, ok := m.e.st.Rect(from); ok {
		m.spot.Set(at)
	}
}

// follow は本文かカーソルが変わったときに、開くか絞り込むか閉じるかを決める。
func (m *picker) follow() {
	armed := m.armed
	m.armed = menuNone
	off, ok := m.e.caret()
	if !ok || !m.e.active || m.e.st.ReadOnly {
		if m.open.Peek() != menuNone {
			m.close()
		}
		return
	}
	buf := m.e.text.buf
	pos := buf.Pos(off)
	before := buf.Slice(buf.Offset(editor.Pos{Line: pos.Line}), off)
	line := off - len(before)
	if m.open.Peek() != menuNone {
		query, ok := m.typedQuery(before, line)
		if !ok {
			m.close()
		} else if query != m.query {
			m.search(query)
		}
		return
	}
	switch {
	case armed == menuNone || m.e.text.codeAt(off):
	case armed == menuSlash:
		rest, ok := strings.CutSuffix(before, "/")
		if ok && (rest == "" || unicode.IsSpace(rune(rest[len(rest)-1])) || m.e.text.content(pos.Line) == off-1) {
			m.start(menuSlash, off-1)
			m.search("")
		}
	case m.e.o.Links != nil && strings.HasSuffix(before, "[["):
		from, embed := off-2, strings.HasSuffix(before, "![[")
		if embed {
			from--
		}
		m.openLink(from, embed)
	}
}

func (m *picker) openLink(from int, embed bool) {
	m.start(menuLink, from)
	m.embed = embed
	m.search("")
}

func (m *picker) mark() string {
	switch {
	case m.keyed:
		return ""
	case m.open.Peek() == menuSlash:
		return "/"
	case m.embed:
		return "![["
	}
	return "[["
}

// typedQuery は一覧を開いてから打った文字。カーソルが離れたら ok は false。
func (m *picker) typedQuery(before string, line int) (query string, ok bool) {
	if m.from < line || m.from-line > len(before) {
		return "", false
	}
	query, ok = strings.CutPrefix(before[m.from-line:], m.mark())
	if m.open.Peek() == menuSlash {
		return query, ok && strings.IndexFunc(query, unicode.IsSpace) < 0
	}
	return query, ok && !strings.Contains(query, "]]")
}

func (m *picker) show(choices []Choice) {
	m.choices.Set(choices)
	m.at.Set(min(m.at.Peek(), max(len(choices)-1, 0)))
}

func (m *picker) search(query string) {
	m.gen++
	gen := m.gen
	if query != m.query {
		m.at.Set(0)
	}
	m.query = query
	if m.cancel != nil {
		m.cancel()
		m.cancel = nil
	}
	if m.open.Peek() == menuSlash {
		m.show(m.slashes(query))
		return
	}
	m.cancel = m.e.o.Links(query, m.embed, func(list []Choice) {
		if gen == m.gen && m.open.Peek() == menuLink {
			m.show(list)
		}
	})
}

// slashes は / の候補。表記をそろえて比べるので、読みがなでもカタカナでも一致する。
func (m *picker) slashes(query string) []Choice {
	e := m.e
	type slash struct {
		label, keys string
		icon        *ui.SVG
		run         func()
	}
	all := []slash{
		{"見出し 1", "h1 heading midashi みだし", icHeading1, func() { e.setPrefix("# ") }},
		{"見出し 2", "h2 heading midashi みだし", icHeading2, func() { e.setPrefix("## ") }},
		{"見出し 3", "h3 heading midashi みだし", icHeading3, func() { e.setPrefix("### ") }},
		{"箇条書き", "list bullet ul kajou かじょうがき", icBullets, func() { e.setPrefix("- ") }},
		{"番号付きリスト", "list number ol bangou ばんごう", icNumbers, func() { e.setPrefix("1. ") }},
		{"チェックリスト", "todo task check", icTasks, func() { e.setPrefix("- [ ] ") }},
		{"引用", "quote blockquote inyou いんよう", icQuote, func() { e.setPrefix("> ") }},
		{"コード", "code block ko-do", icCodeBlock, func() { e.insertBlock("```\n\n```", 4) }},
		{"表", "table hyou ひょう", icTable, func() {
			e.insertBlock("|  |  |  |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |", 2)
		}},
		{"数式", "math tex latex suushiki すうしき", icMath, func() { e.insertBlock("$$\n\n$$", 3) }},
		{"図（Mermaid）", "mermaid diagram zu ず", icDiagram, func() { e.insertBlock("```mermaid\n\n```", 11) }},
		{"区切り線", "hr rule divider line くぎりせん", kit.IcMinus, func() { e.insertBlock("---\n", 4) }},
	}
	if e.o.Links != nil {
		all = append(all, slash{"リンク", "link rinku", kit.IcLink, func() { m.begin("[[") }})
		if e.o.Embed != nil {
			all = append(all, slash{"素材の埋め込み", "embed image video audio umekomi うめこみ そざい", kit.IcImage, func() { m.begin("![[") }})
		}
	}
	fold := func(v string) string { return strings.ToLower(foldKana(v)) }
	q := fold(query)
	var out []Choice
	for _, c := range all {
		if strings.Contains(fold(c.label), q) || strings.Contains(fold(c.keys), q) {
			out = append(out, Choice{Key: c.label, Label: c.label, Icon: c.icon, Run: c.run})
		}
	}
	return out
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

// begin は [[ か ![[ を入れて、リンクの一覧を開く。
func (m *picker) begin(mark string) {
	from := m.e.st.Cursor()
	m.e.st.Insert(mark)
	m.openLink(from, mark[0] == '!')
}

func (m *picker) choose(c Choice) {
	e := m.e
	from, to := m.from, e.st.Cursor()
	m.close()
	e.text.buf.Transact(func() {
		if from < to {
			e.text.buf.Edit(editor.Edit{Start: from, End: to})
		}
		e.st.Select(from, from)
		c.Run()
	})
}

func (m *picker) key(ev editor.InputEvent) bool {
	list := m.choices.Peek()
	if m.open.Peek() == menuNone || ev.Mods != 0 {
		return false
	}
	if ev.Key == ui.KeyEscape {
		m.close()
		return true
	}
	if len(list) == 0 {
		return false
	}
	switch at := m.at.Peek(); ev.Key {
	case ui.KeyDown:
		m.at.Set((at + 1) % len(list))
	case ui.KeyUp:
		m.at.Set((at + len(list) - 1) % len(list))
	case ui.KeyEnter, ui.KeyTab:
		m.choose(list[at])
	default:
		return false
	}
	return true
}

// floatAt は本文の中の at に付けて、on の間だけ出す面。フォーカスは本文に残す。
func floatAt(at *ui.Signal[ui.Rect], on func() bool, place ui.Placement, fn func(panel ui.Element)) {
	spot := ui.Box().PassThrough(true).Style(s.Position(s.Absolute), s.Dynamic(func() s.Attr {
		r := at.Get()
		return s.Of(s.Left(r.X), s.Top(r.Y), s.Width(max(r.W, 1)), s.Height(r.H))
	}))
	ui.Show(on, func() {
		ui.AttachTo(spot, place, func(panel ui.Element) {
			panel.KeepFocus()
			fn(panel)
		})
	})
}

func (m *picker) view() {
	shown := func() bool {
		return m.open.Get() == menuLink || m.open.Get() == menuSlash && len(m.choices.Get()) > 0
	}
	floatAt(m.spot, shown, ui.Placement{Side: ui.SideBottom, Offset: 4}, func(panel ui.Element) {
		panel.Role(ui.RoleListBox).Label("挿入する項目").Style(m.e.look.Menu)
		ui.Show(func() bool { return len(m.choices.Get()) == 0 }, func() {
			ui.Text("一致する項目がありません").Style(s.Padding(6, 8), s.FontSize(m.e.look.Small), s.TextColor(m.e.look.Muted))
		})
		ui.For(m.choices.Get, func(c Choice) string { return c.Key }, func(c Choice) {
			index := func() int {
				return slices.IndexFunc(m.choices.Get(), func(o Choice) bool { return o.Key == c.Key })
			}
			row := ui.Row().Style(m.e.look.Row, s.When(func() bool { return index() == m.at.Get() }, m.e.look.RowOn)).Role(ui.RoleOption).Label(c.Label)
			row.OnHover(func(on bool) {
				if on {
					m.at.Set(ui.Untrack(index))
				}
			}).OnClick(func() { m.choose(c) }).Children(func() {
				ui.Icon(c.Icon).Style(s.FontSize(15), s.TextColor(m.e.look.Muted), s.NoShrink(true))
				ui.Text(c.Label).Style(kit.OneLine, s.MinWidth(0), s.Grow(1))
				if c.Side != "" {
					ui.Text(c.Side).Style(kit.OneLine, s.MaxWidth(110), s.NoShrink(true), s.FontSize(m.e.look.Tiny), s.TextColor(m.e.look.Muted))
				}
			})
		})
	})
}

// formatBar は文字を選んだときに上に出す書式のバー。
type formatBar struct {
	e     *Editor
	open  *ui.Signal[bool]
	spot  *ui.Signal[ui.Rect]
	marks *ui.Signal[[]string]
}

func newFormatBar(e *Editor) *formatBar {
	return &formatBar{e: e, open: ui.NewSignal(false), spot: ui.NewSignal(ui.Rect{}), marks: ui.NewSignalFunc[[]string](nil, slices.Equal)}
}

var formats = []struct {
	mark, label, keys string
	icon              *ui.SVG
}{
	{"**", "太字", "Ctrl B", icBold},
	{"*", "斜体", "Ctrl I", icItalic},
	{"~~", "取り消し線", "Ctrl Alt X", icStrike},
	{"`", "コード", "Ctrl E", kit.IcCode},
}

func (b *formatBar) follow() {
	e := b.e
	sel := e.st.Selection()
	from, to := sel.Start(), sel.End()
	if !e.active || e.st.ReadOnly || e.held || from == to || e.text.codeAt(from) || e.text.codeAt(to) || strings.TrimSpace(e.text.buf.Slice(from, to)) == "" {
		b.open.Set(false)
		return
	}
	at, ok := e.st.Rect(from)
	if ok {
		b.spot.Set(at)
	}
	var marks []string
	for _, f := range formats {
		if _, on := e.text.formatAt(from, to, f.mark); on {
			marks = append(marks, f.mark)
		}
	}
	b.marks.Set(marks)
	b.open.Set(ok)
}

func (b *formatBar) view() {
	floatAt(b.spot, b.open.Get, ui.Placement{Side: ui.SideTop, Offset: 6}, func(panel ui.Element) {
		panel.Role(ui.RoleToolbar).Label("書式").Style(b.e.look.Bar)
		for _, f := range formats {
			ui.Box().Style(b.e.look.Button, s.When(func() bool { return slices.Contains(b.marks.Get(), f.mark) }, b.e.look.ButtonOn)).
				Label(f.label).Tooltip(f.label + "（" + f.keys + "）").OnClick(func() { b.e.wrap(f.mark) }).
				Children(func() { ui.Icon(f.icon).Style(s.FontSize(16)) })
		}
	})
}

var (
	icHeading1  = kit.LineIcon(`<path d="M4 6v12M12 6v12M4 12h8M16.5 10.5l3-2V18"/>`)
	icHeading2  = kit.LineIcon(`<path d="M4 6v12M12 6v12M4 12h8M16.5 11a2.3 2.3 0 1 1 4.2 1.4L16.5 18h4.6"/>`)
	icHeading3  = kit.LineIcon(`<path d="M4 6v12M12 6v12M4 12h8M16.6 9.4a2.2 2.2 0 1 1 2.1 3.2 2.5 2.5 0 1 1-2.4 3.6"/>`)
	icBullets   = kit.LineIcon(`<path d="M9 6h12M9 12h12M9 18h12M4 6h.01M4 12h.01M4 18h.01"/>`)
	icNumbers   = kit.LineIcon(`<path d="M10 6h11M10 12h11M10 18h11M3.5 5 5 4v5M3.5 14.6a1.5 1.5 0 1 1 2.6 1L3.5 19h3"/>`)
	icTasks     = kit.LineIcon(`<rect x="3" y="4.5" width="6" height="6" rx="1.5"/><path d="m3.5 17 2 2 3.5-4M13 6h8M13 12h8M13 18h8"/>`)
	icQuote     = kit.LineIcon(`<path d="M4 5v14M9 7h12M9 12h12M9 17h7"/>`)
	icCodeBlock = kit.LineIcon(`<rect x="3" y="3" width="18" height="18" rx="2.5"/><path d="m10 9-3 3 3 3M14 9l3 3-3 3"/>`)
	icTable     = kit.LineIcon(`<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9.5h18M3 15h18M10 4v16"/>`)
	icMath      = kit.LineIcon(`<path d="M18 7V5a1 1 0 0 0-1-1H6.5a.5.5 0 0 0-.4.8l4.5 6a2 2 0 0 1 0 2.4l-4.5 6a.5.5 0 0 0 .4.8H17a1 1 0 0 0 1-1v-2"/>`)
	icDiagram   = kit.LineIcon(`<rect x="3" y="3" width="8" height="8" rx="2"/><path d="M7 11v4a2 2 0 0 0 2 2h4"/><rect x="13" y="13" width="8" height="8" rx="2"/>`)
	icBold      = kit.LineIcon(`<path d="M7 4.5h6a3.75 3.75 0 0 1 0 7.5H7zM7 12h7a3.75 3.75 0 0 1 0 7.5H7z"/>`)
	icItalic    = kit.LineIcon(`<path d="M18 4.5h-7M13 19.5H6M14.5 4.5l-5 15"/>`)
	icStrike    = kit.LineIcon(`<path d="M4 12h16M17 7.5C16.5 5.6 14.7 4.5 12 4.5c-2.8 0-4.8 1.4-4.8 3.7 0 .9.3 1.7.9 2.3M7 16.5c.6 1.9 2.4 3 5 3 2.8 0 4.8-1.4 4.8-3.7 0-.6-.1-1.2-.4-1.6"/>`)
)
