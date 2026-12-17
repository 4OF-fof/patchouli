package main

import (
	"slices"
	"strings"
	"time"
	"unicode"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/editor"
)

type menuKind int

const (
	menuNone menuKind = iota
	menuSlash
	menuLink
)

// noteMenu はカーソルの下に出す候補の一覧。/ で書式やブロックを、[[ で項目へのリンクを選ぶ。本文に打ち続けた文字で絞り込む。
type noteMenu struct {
	e *noteEditor
	// open は一覧を出しているか。from は / か [[ の始まりで、embed なら ![[、keyed なら Ctrl / で開いて記号がない
	open  *ui.Signal[menuKind]
	from  int
	embed bool
	keyed bool
	// armed は打った文字で開いてよい一覧
	armed   menuKind
	query   string
	choices *ui.Signal[[]noteChoice]
	at      *ui.Signal[int]
	spot    *ui.Signal[ui.Rect]
	// gen は検索のたびに増やし、前の検索の答えを捨てる
	gen    int
	cancel func()
}

type noteChoice struct {
	key, label, side string
	icon             *ui.SVG
	run              func()
}

const noteMenuMax = 8

func newNoteMenu(e *noteEditor) *noteMenu {
	return &noteMenu{e: e, open: ui.NewSignal(menuNone), at: ui.NewSignal(0), spot: ui.NewSignal(ui.Rect{}),
		choices: ui.NewSignalFunc[[]noteChoice](nil, nil)}
}

func (m *noteMenu) close() {
	m.gen++
	m.query, m.keyed, m.armed = "", false, menuNone
	m.open.Set(menuNone)
	m.choices.Set(nil)
}

// typed は文字を打ったとき。本文に入る前に呼ばれる。
func (m *noteMenu) typed(text string) {
	m.armed = map[string]menuKind{"/": menuSlash, "[": menuLink}[text]
}

// openSlash は / を打たずに開く。
func (m *noteMenu) openSlash() {
	if off, ok := m.e.caret(); ok && !m.e.d.text.codeAt(off) {
		m.start(menuSlash, off)
		m.keyed = true
		m.search("")
	}
}

func (m *noteMenu) start(kind menuKind, from int) {
	m.close()
	m.from = from
	m.at.Set(0)
	m.open.Set(kind)
	if at, ok := m.e.st.Rect(from); ok {
		m.spot.Set(at)
	}
}

// follow は本文かカーソルが変わったときに、開くか絞り込むか閉じるかを決める。
func (m *noteMenu) follow() {
	armed := m.armed
	m.armed = menuNone
	off, ok := m.e.caret()
	if !ok || !m.e.active || m.e.st.ReadOnly {
		if m.open.Peek() != menuNone {
			m.close()
		}
		return
	}
	buf := m.e.d.buf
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
	case armed == menuNone || m.e.d.text.codeAt(off):
	case armed == menuSlash:
		rest, ok := strings.CutSuffix(before, "/")
		if ok && (rest == "" || unicode.IsSpace(rune(rest[len(rest)-1])) || m.e.d.text.content(pos.Line) == off-1) {
			m.start(menuSlash, off-1)
			m.search("")
		}
	case strings.HasSuffix(before, "[["):
		from, embed := off-2, strings.HasSuffix(before, "![[")
		if embed {
			from--
		}
		m.openLink(from, embed)
	}
}

func (m *noteMenu) openLink(from int, embed bool) {
	m.start(menuLink, from)
	m.embed = embed
	m.search("")
}

func (m *noteMenu) mark() string {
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
func (m *noteMenu) typedQuery(before string, line int) (query string, ok bool) {
	if m.from < line || m.from-line > len(before) {
		return "", false
	}
	query, ok = strings.CutPrefix(before[m.from-line:], m.mark())
	if m.open.Peek() == menuSlash {
		return query, ok && strings.IndexFunc(query, unicode.IsSpace) < 0
	}
	return query, ok && !strings.Contains(query, "]]")
}

func (m *noteMenu) show(choices []noteChoice) {
	m.choices.Set(choices)
	m.at.Set(min(m.at.Peek(), max(len(choices)-1, 0)))
}

func (m *noteMenu) search(query string) {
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
	a, d := m.e.a, m.e.d
	if strings.TrimSpace(query) == "" {
		m.show(m.links(m.recent()))
		return
	}
	m.cancel = m.e.vs.ctx.After(80*time.Millisecond, func() {
		go func() {
			var hits []struct {
				ID string `json:"id"`
			}
			err := a.call("items.search", a.withToday(map[string]any{"library": d.lib, "query": query, "chips": []map[string]any{}}), &hits)
			a.post(func() {
				if err != nil || gen != m.gen || m.open.Peek() != menuLink {
					return
				}
				var items []*Item
				for _, h := range hits {
					if it := d.item(h.ID); it != nil && m.fits(it) && len(items) < noteMenuMax {
						items = append(items, it)
					}
				}
				m.show(m.links(items))
			})
		}()
	})
}

// fits は候補にしてよい項目か。ノート自身は出さず、ノートは埋め込めない。
func (m *noteMenu) fits(it *Item) bool {
	return it.ID != m.e.d.id && !(m.embed && it.Data.Peek().Note)
}

// recent は新しい順の候補。ノートと同じフォルダの項目を先に出す。
func (m *noteMenu) recent() []*Item {
	d := m.e.d
	l := d.a.lib(d.lib)
	if l == nil {
		return nil
	}
	folder := ""
	if it := d.item(d.id); it != nil {
		folder = it.Data.Peek().Folder
	}
	var items []*Item
	for _, it := range l.items {
		if m.fits(it) {
			items = append(items, it)
		}
	}
	slices.SortFunc(items, func(x, y *Item) int {
		a, b := x.Data.Peek(), y.Data.Peek()
		if near := a.Folder == folder; near != (b.Folder == folder) {
			if near {
				return -1
			}
			return 1
		}
		if a.Mtime != b.Mtime {
			if a.Mtime > b.Mtime {
				return -1
			}
			return 1
		}
		return strings.Compare(a.ID, b.ID)
	})
	return items[:min(len(items), noteMenuMax)]
}

func (m *noteMenu) links(items []*Item) []noteChoice {
	out := make([]noteChoice, len(items))
	for i, it := range items {
		d := it.Data.Peek()
		out[i] = noteChoice{key: it.ID, label: titleOf(d), side: m.e.a.folderPath(it.Lib, d.Folder), icon: kindIcon(kindOf(d)), run: func() {
			m.e.st.Insert(noteRef(it.Data.Peek(), m.embed))
		}}
	}
	return out
}

// slashes は / の候補。表記をそろえて比べるので、読みがなでもカタカナでも一致する。
func (m *noteMenu) slashes(query string) []noteChoice {
	e := m.e
	all := []struct {
		label, keys string
		icon        *ui.SVG
		run         func()
	}{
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
		{"区切り線", "hr rule divider line くぎりせん", icMinus, func() { e.insertBlock("---\n", 4) }},
		{"リンク", "link rinku", icLink, func() { m.begin("[[") }},
		{"素材の埋め込み", "embed image video audio umekomi うめこみ そざい", icImage, func() { m.begin("![[") }},
	}
	fold := func(v string) string { return strings.ToLower(foldKana(v)) }
	q := fold(query)
	var out []noteChoice
	for _, c := range all {
		if strings.Contains(fold(c.label), q) || strings.Contains(fold(c.keys), q) {
			out = append(out, noteChoice{key: c.label, label: c.label, icon: c.icon, run: c.run})
		}
	}
	return out
}

// begin は [[ か ![[ を入れて、リンクの一覧を開く。
func (m *noteMenu) begin(mark string) {
	from := m.e.st.Cursor()
	m.e.st.Insert(mark)
	m.openLink(from, mark[0] == '!')
}

func (m *noteMenu) choose(c noteChoice) {
	e := m.e
	from, to := m.from, e.st.Cursor()
	m.close()
	e.d.buf.Transact(func() {
		if from < to {
			e.d.buf.Edit(editor.Edit{Start: from, End: to})
		}
		e.st.Select(from, from)
		c.run()
	})
}

func (m *noteMenu) key(ev editor.InputEvent) bool {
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

var (
	floatPanel = s.Of(s.Background(cPaper), s.BorderWidth(1), s.BorderColor(cLineStrong), s.Radius(8),
		s.Shadow(s.BoxShadow{Y: 6, Blur: 24, Color: s.RGBA(0, 0, 0, 0.16)}))
	noteMenuBox = s.Of(floatPanel, s.Width(300), s.Padding(5), popupIn(ui.SideBottom))
	noteBarBox  = s.Of(floatPanel, rowC, s.Gap(2), s.Padding(4), popupIn(ui.SideTop))
)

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

func (m *noteMenu) view() {
	shown := func() bool {
		return m.open.Get() == menuLink || m.open.Get() == menuSlash && len(m.choices.Get()) > 0
	}
	floatAt(m.spot, shown, ui.Placement{Side: ui.SideBottom, Offset: 4}, func(panel ui.Element) {
		panel.Role(ui.RoleListBox).Label("挿入する項目").Style(noteMenuBox)
		ui.Show(func() bool { return len(m.choices.Get()) == 0 }, func() {
			ui.Text("一致する項目がありません").Style(s.Padding(6, 8), s.FontSize(fsControl), s.TextColor(cMuted))
		})
		ui.For(m.choices.Get, func(c noteChoice) string { return c.key }, func(c noteChoice) {
			index := func() int {
				return slices.IndexFunc(m.choices.Get(), func(o noteChoice) bool { return o.key == c.key })
			}
			row := ui.Row().Style(pickRow, s.When(func() bool { return index() == m.at.Get() }, sideRowOn)).Role(ui.RoleOption).Label(c.label)
			row.OnHover(func(on bool) {
				if on {
					m.at.Set(ui.Untrack(index))
				}
			}).OnClick(func() { m.choose(c) }).Children(func() {
				ui.Icon(c.icon).Style(s.FontSize(15), s.TextColor(cMuted), s.NoShrink(true))
				ui.Text(c.label).Style(oneLine, s.MinWidth(0), s.Grow(1))
				if c.side != "" {
					ui.Text(c.side).Style(oneLine, s.MaxWidth(110), s.NoShrink(true), s.FontSize(fsTiny), s.TextColor(cMuted))
				}
			})
		})
	})
}

// noteBar は文字を選んだときに上に出す書式のバー。
type noteBar struct {
	e     *noteEditor
	open  *ui.Signal[bool]
	spot  *ui.Signal[ui.Rect]
	marks *ui.Signal[[]string]
}

func newNoteBar(e *noteEditor) *noteBar {
	return &noteBar{e: e, open: ui.NewSignal(false), spot: ui.NewSignal(ui.Rect{}), marks: ui.NewSignalFunc[[]string](nil, slices.Equal)}
}

var noteFormats = []struct {
	mark, label, keys string
	icon              *ui.SVG
}{
	{"**", "太字", "Ctrl B", icBold},
	{"*", "斜体", "Ctrl I", icItalic},
	{"~~", "取り消し線", "Ctrl Alt X", icStrike},
	{"`", "コード", "Ctrl E", icCode},
}

func (b *noteBar) follow() {
	e := b.e
	sel := e.st.Selection()
	from, to := sel.Start(), sel.End()
	if !e.active || e.st.ReadOnly || e.held || from == to || e.d.text.codeAt(from) || e.d.text.codeAt(to) || strings.TrimSpace(e.d.buf.Slice(from, to)) == "" {
		b.open.Set(false)
		return
	}
	at, ok := e.st.Rect(from)
	if ok {
		b.spot.Set(at)
	}
	var marks []string
	for _, f := range noteFormats {
		if _, on := e.d.text.formatAt(from, to, f.mark); on {
			marks = append(marks, f.mark)
		}
	}
	b.marks.Set(marks)
	b.open.Set(ok)
}

func (b *noteBar) view() {
	floatAt(b.spot, b.open.Get, ui.Placement{Side: ui.SideTop, Offset: 6}, func(panel ui.Element) {
		panel.Role(ui.RoleToolbar).Label("書式").Style(noteBarBox)
		for _, f := range noteFormats {
			ui.Box().Style(iconButton, s.When(func() bool { return slices.Contains(b.marks.Get(), f.mark) }, iconButtonOn)).
				Label(f.label).Tooltip(f.label + "（" + f.keys + "）").OnClick(func() { b.e.wrap(f.mark) }).
				Children(func() { ui.Icon(f.icon).Style(s.FontSize(16)) })
		}
	})
}
