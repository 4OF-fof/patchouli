package main

import (
	"fmt"
	"math"
	"slices"
	"sort"
	"strings"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/editor"
	"github.com/egoist/mygo/ui/markdown"
	"github.com/egoist/mygo/ui/markdown/parser"

	"github.com/4OF-fof/patchouli/sdk/go/note"
)

// noteLeading と monoLeading は行の高さの、文字の大きさに対する割合。
const (
	noteLeading = 1.85
	monoLeading = 1.7
)

var (
	noteFont     = editor.Font{Family: "system-ui", Size: 15}
	noteMono     = editor.Font{Family: "monospace", Size: 13}
	noteHeadings = [6]editor.Font{{Size: 26, Weight: 700}, {Size: 21, Weight: 700}, {Size: 18, Weight: 600}, {Size: 16, Weight: 600}, {Size: 15, Weight: 600}, {Size: 14, Weight: 600}}
)

func noteTheme(t *ui.Theme) *editor.Theme {
	out := editor.DefaultTheme(t)
	out.Background, out.Text, out.Cursor, out.Selection = s.Transparent, cInk2, cInk, cAccentSoft
	out.InactiveSelection, out.MatchingBracket, out.Occurrence = cHover, s.Transparent, s.Transparent
	for k, v := range map[editor.TokenKind]editor.TokenStyle{
		editor.TokenPunctuation: {Color: cMuted},
		editor.TokenHeading:     {Color: cInk},
		editor.TokenStrong:      {Color: cInk, Bold: true},
		editor.TokenEmphasis:    {Italic: true},
		tokenStrongEm:           {Color: cInk, Bold: true, Italic: true},
		editor.TokenDeleted:     {Color: cInk3, Strikethrough: true},
		editor.TokenCode:        {Color: cInk, Font: noteMono.Family, SizeScale: 0.88},
		editor.TokenLink:        {Color: cAccent},
		tokenStrongLink:         {Color: cAccent, Bold: true},
		editor.TokenInvalid:     {Color: cMuted, Strikethrough: true},
	} {
		out.Tokens[k] = v
	}
	return out
}

// noteEditor はノートの本文を、読んだときの形のまま書き直せるように出す画面。記号は隠し、カーソルが触れた書式だけ元の文字を見せる。
type noteEditor struct {
	a  *App
	d  *noteDoc
	vs *viewerState
	st *editor.State
	// box は本文の箱。エディタの下に地と箇条書きの印を、上の over にほかの参加者のカーソルを描く
	box, el, over ui.Element
	// page は本文を送る部品で、sheet はその中身
	page, sheet ui.Element
	// active は本文にフォーカスがあるか
	active bool
	sels   []editor.Selection
	// head と version は前に見たカーソルと本文の版。chase は動いたカーソルを、描くたびに表示の中へ入れる残りの回数。
	// 離れた行の高さは見積もりで、描いてから決まるので、1 回では届かないことがある
	head    int
	version uint64
	chase   int
	// keep はほかの参加者の編集を入れる前に表示の上端にあった行の始まりで、keepY はその高さ。keepFor は描くたびに戻す残りの回数
	keep, keepFor int
	keepY         float32
	// held はポインターのボタンを押している間。pointer はそのときのウィンドウの中の位置で、extend は範囲を伸ばす次の回の取り消し
	held    bool
	pointer ui.Point
	extend  func()
	// placed は置いてある描いたものの中身。変わらなければ置き直さず、画像と表を作り直さない
	placed []string
	// faces は描いたものごとの、今の本文での insets の番号。上の行が増減しても部品は作り直されないので、位置はここから引く
	faces []int
	// tables は描いた表の部品
	tables map[int]ui.Element
	// shown は show のたびに増やす。描いた数式と図は、これを見て元の文字の変わったものを描き直す
	shown *ui.Signal[int]
	// rawMaths は元の文字のまま見せている文中の数式
	rawMaths []noteMath

	menu    *noteMenu
	reading *noteReading
	bar     *noteBar
	host    *noteHost
	// dropAt はファイルをドロップする位置。なければ -1
	dropAt int
}

func (a *App) newNoteEditor(d *noteDoc, vs *viewerState) *noteEditor {
	e := &noteEditor{a: a, d: d, vs: vs, dropAt: -1, tables: map[int]ui.Element{}, shown: ui.NewSignal(0)}
	e.menu, e.bar, e.reading = newNoteMenu(e), newNoteBar(e), newNoteReading(e)
	e.host = a.newNoteHost(d.lib, vs, d.item, e.open)
	e.st = &editor.State{
		Buffer: d.buf, Font: noteFont, LineHeight: noteLeading, Theme: noteTheme(ui.Untrack(ui.Current().Theme)), Label: "ノートの本文",
		SoftWrap: true, FitContent: true, NoScrollbars: true, LineNumbers: editor.LineNumbersOff, GutterPadding: -1, Whitespace: editor.WhitespaceNone,
		NoIndentGuides: true, NoFolding: true, NoActiveLine: true, NoAutoClose: true, NoDefinitionLink: true,
		ReadOnly: !d.ready.Peek(), OnInput: e.input, OnDefinition: e.follow, OnHover: e.hover, Bindings: noteBindings,
	}
	return e
}

// view は本文を置く。高さは本文に合わせるので、送るのは外側。
func (e *noteEditor) view() {
	c := ui.Current()
	e.box = ui.Box().Style(s.Width(s.Fill)).Draw(e.paint).ObserveInput(e.pressTable).Children(func() {
		// 本文より広い画像を切り抜かない
		e.el = editor.View(e.st).Style(s.Width(s.Fill), s.Overflow(s.Visible)).OnMenuPress(e.menuPress).ContextMenu(e.contextMenu)
		e.over = ui.Box().Style(absFill).PassThrough(true).Draw(e.paintOver)
		e.menu.view()
		e.bar.view()
	})
	ui.Watch(c.Theme, func(t, _ *ui.Theme) {
		e.st.Theme = noteTheme(t)
		e.st.Refresh()
	})
	ui.Watch(e.d.ready.Get, func(ready, _ bool) {
		if ready {
			// 参加して届いた本文のあとにカーソルが残っている
			e.st.Select(0, 0)
		}
		e.st.ReadOnly = !ready
		e.st.Refresh()
	})
	ui.WatchFunc(func() struct{} {
		e.st.Version()
		e.st.Selections()
		e.st.Composing()
		e.el.FocusWithin()
		return struct{}{}
	}, func(_, _ struct{}) { e.changed() }, nil)
	ui.WatchFunc(e.d.peers.Get, func(peers, _ []note.Peer) { e.showPeers(peers) }, nil)
	ui.Watch(e.a.figures.version.Get, func(_, _ int) {
		if !ui.Untrack(e.st.Composing) {
			e.show()
			e.box.Repaint()
		}
	})
	ui.WatchFunc(e.brokenLinks, func(_, _ []string) {
		e.d.text.relink()
		e.show()
		e.el.Repaint()
	}, slices.Equal)
	e.reading.view()
	ui.OnCleanup(func() {
		// エディタは外れたあとにフォーカスを失うと落ちるので、外れる前に移す
		if ui.Untrack(e.el.FocusWithin) && e.vs.home.Valid() {
			e.vs.home.Focus()
		}
		if e.d.typing == e {
			e.d.typing = nil
			e.d.note.Hold(false)
		}
		e.unpoint()
		e.d.editors = slices.DeleteFunc(e.d.editors, func(o *noteEditor) bool { return o == e })
		if e.vs.note == e {
			e.vs.note = nil
		}
	})
	e.vs.note = e
	e.d.editors = append(e.d.editors, e)
}

// brokenLinks はリンク先の項目がないリンクの ID。
func (e *noteEditor) brokenLinks() []string {
	if l := e.a.lib(e.d.lib); l != nil {
		l.Loaded.Get()
		l.Changed.Get()
	}
	var out []string
	for _, id := range e.d.text.targets() {
		if e.d.item(id) == nil && !slices.Contains(out, id) {
			out = append(out, id)
		}
	}
	return out
}

// changed は本文・選択・変換・フォーカスのどれかが変わったとき。
func (e *noteEditor) changed() {
	e.active, e.sels = e.el.FocusWithin(), e.st.Selections()
	d := e.d
	composing := e.st.Composing()
	switch {
	case composing:
		d.typing = e
		d.note.Hold(true)
	case d.typing == e:
		d.typing = nil
		d.note.Hold(false)
	}
	d.note.Changed()
	if e.active {
		d.pointer = e
		sel := e.st.Selection()
		d.note.SetCursor(sel.Anchor, sel.Head)
	} else {
		e.unpoint()
	}
	if len(d.peers.Peek()) > 0 {
		d.peers.Set(d.note.Peers())
	}
	if !composing {
		e.show()
	}
	sel, version := e.st.Selection(), d.buf.Version()
	moved := sel.Head != e.head
	if version != e.version {
		moved = version != d.remote
	}
	if moved && e.active {
		all := sel.Start() == 0 && sel.End() == d.buf.Len() && sel.Start() < sel.End()
		if !all && !e.held {
			e.chase = 3
		}
	}
	e.head, e.version = sel.Head, version
	e.menu.follow()
	e.bar.follow()
	e.box.Repaint()
	e.over.Repaint()
}

// reveal はカーソルを表示の中に入れる。エディタの高さを本文に合わせているので、エディタは自分では送らない。
func (e *noteEditor) reveal() {
	if at, ok := e.st.Rect(e.st.Cursor()); ok && e.el.Valid() {
		const room = 40
		e.el.Reveal(ui.Rect{X: at.X, Y: at.Y - room, W: 1, H: at.H + 2*room})
		if e.chase > 0 {
			e.box.Repaint()
		}
	}
}

// hold はほかの参加者の編集 edits を入れる前に、表示の上端の行を覚える。描いたあとに settle が同じ高さへ戻す。
func (e *noteEditor) hold(edits []editor.Edit) {
	if !e.el.Valid() {
		return
	}
	if e.keepFor == 0 {
		shown := e.el.Shown()
		n := e.d.buf.LineCount()
		line := sort.Search(n, func(i int) bool { return float32(e.st.LineTop(i)) >= shown.Y })
		if shown.Y <= 0 || line == n {
			return
		}
		e.keep = e.d.buf.Offset(editor.Pos{Line: line})
		_, e.keepY = e.el.LocalToWindow(0, float32(e.st.LineTop(line)))
	}
	e.keepFor = 3
	at := e.keep
	for _, ed := range edits {
		if ed.End <= at {
			e.keep += len(ed.Text) - (ed.End - ed.Start)
		}
	}
}

func (e *noteEditor) settle() {
	if !e.el.Valid() {
		return
	}
	_, y := e.el.LocalToWindow(0, float32(e.st.LineTop(e.d.buf.Pos(min(e.keep, e.d.buf.Len())).Line)))
	if by := y - e.keepY; abs32(by) >= 1 {
		_, top := e.sheet.LocalToWindow(0, 0)
		_, from := e.page.LocalToWindow(0, 0)
		e.page.ScrollTo(0, from-top+by)
	}
	if e.keepFor > 0 {
		e.box.Repaint()
	}
}

// drag はポインターで選んでいるとき。ポインターが表示の外にある間は、範囲を伸ばして送り続ける。
func (e *noteEditor) drag() {
	if e.extend != nil {
		return
	}
	e.extend = e.vs.ctx.After(30*time.Millisecond, func() {
		e.extend = nil
		shown := e.el.Shown()
		_, y, ok := e.el.WindowToLocal(e.pointer.X, e.pointer.Y)
		if !e.held || !ok || y >= shown.Y && y <= shown.Y+shown.H {
			return
		}
		e.el.Reveal(ui.Rect{Y: y, W: 1, H: 1})
		e.st.Select(e.st.Selection().Anchor, e.offsetIn(e.pointer))
		e.drag()
	})
}

// turn は表示の高さの分だけカーソルを動かす。
func (e *noteEditor) turn(by float32, extend bool) {
	sel := e.st.Selection()
	at, ok := e.st.Rect(sel.Head)
	if !ok {
		return
	}
	to := e.nearest(ui.Point{X: at.X, Y: at.Y + at.H/2 + by*max(e.el.Shown().H-at.H, at.H)})
	if extend {
		e.st.Select(sel.Anchor, to)
	} else {
		e.st.Select(to, to)
	}
}

func (e *noteEditor) unpoint() {
	if e.d.pointer == e {
		e.d.pointer = nil
		e.d.note.SetCursor(-1, -1)
	}
}

// touches は from から to にカーソルか選んでいる範囲が触れているか。
func (e *noteEditor) touches(from, to int) bool {
	return e.active && slices.ContainsFunc(e.sels, func(c editor.Selection) bool { return c.Start() <= to && c.End() >= from })
}

func (e *noteEditor) raw(ld *noteLead) bool {
	return (ld.kind == leadNumber || ld.kind == leadTask) && e.touches(ld.mark, ld.markEnd)
}

// show は隠す記号と描いたものを、今のカーソルに合わせる。
func (e *noteEditor) show() {
	t := e.d.text
	t.read()
	reps := e.maths()
	var blocks []editor.Block
	var placed []string
	e.faces = e.faces[:0]
	for i := range t.insets {
		in := t.insets[i]
		near := e.touches(in.from, in.to)
		if !near && (in.alone || in.table != "" || in.figure != figureNone) {
			end := len(t.src)
			if in.last+1 < len(t.starts) {
				end = t.starts[in.last+1]
			}
			reps = append(reps, editor.Replacement{Start: in.from, End: end})
		}
		if near && in.table != "" {
			continue
		}
		indent := float32(0)
		if ld := t.leadAt(in.first); ld != nil {
			indent = ld.width
		}
		n := len(blocks)
		e.faces = append(e.faces, i)
		b := editor.Block{Line: in.first, Height: float32(in.last-in.first+1) * 32, Interactive: true}
		switch {
		case in.figure != figureNone:
			if near {
				b.Line = in.last
			}
			if f := e.a.figures.get(in.figure, in.src); f != nil && f.problem == "" {
				_, b.Height = f.size(in.figure, noteFont.Size, 1)
				b.Height += 2 * figurePad
			}
			b.Content = func(el ui.Element, _ editor.Block) { e.figure(el, n, in, near, indent) }
		case in.table != "":
			b.Content = func(el ui.Element, _ editor.Block) { e.table(el, n, in.table, indent) }
		default:
			b.Height = 260
			b.Content = func(el ui.Element, _ editor.Block) { e.pictures(el, n, in.pics, in.alone, indent) }
		}
		blocks = append(blocks, b)
		placed = append(placed, fmt.Sprintf("%v %q %q %v %d %v", indent, in.table, in.pics, in.alone, in.figure, near))
	}
	for i := range t.leads {
		ld := &t.leads[i]
		font := t.fontOf(ld.line)
		switch {
		case e.raw(ld):
			if ld.start < ld.mark {
				reps = append(reps, editor.Replacement{Start: ld.start, End: ld.mark, Text: spaces(font, ld.outer)})
			}
		case ld.kind == leadTask:
			reps = append(reps, editor.Replacement{Start: ld.start, End: ld.end - 1, Text: spaces(font, ld.width)},
				editor.Replacement{Start: ld.end - 1, End: ld.end, Width: 0.1, Interactive: true, Label: checkLabel(ld.done), Content: e.check(ld)})
		default:
			reps = append(reps, editor.Replacement{Start: ld.start, End: ld.end, Text: spaces(font, ld.width)})
		}
	}
	for _, h := range t.hides {
		if !e.touches(h.from, h.to) {
			reps = append(reps, editor.Replacement{Start: h.start, End: h.end})
		}
	}
	// エディタは重なるものの後ろを捨てるので、置いてあるものと比べられるように先に捨てる
	slices.SortStableFunc(reps, func(a, b editor.Replacement) int { return a.Start - b.Start })
	end := 0
	reps = slices.DeleteFunc(reps, func(r editor.Replacement) bool {
		if r.Start < end {
			return true
		}
		end = r.End
		return false
	})
	if !slices.EqualFunc(e.st.Replacements(), reps, sameReplacement) {
		e.st.SetReplacements(reps)
	}
	if !slices.Equal(e.placed, placed) || !slices.EqualFunc(e.st.Blocks(), blocks, func(a, b editor.Block) bool { return a.Line == b.Line }) {
		e.placed = placed
		e.st.SetBlocks(blocks)
	}
	e.shown.Set(e.shown.Peek() + 1)
	e.reading.set(t.heads)
}

// maths は文中の数式を描いたもので置き換え、背の高い数式のある行を高くする。
func (e *noteEditor) maths() []editor.Replacement {
	t := e.d.text
	e.rawMaths = e.rawMaths[:0]
	var reps []editor.Replacement
	var problems []editor.Diagnostic
	tall := map[int]float32{}
	for _, m := range t.maths {
		f, near := e.a.figures.get(figureInline, m.tex), e.touches(m.start, m.end)
		if f == nil || f.problem != "" || near {
			e.rawMaths = append(e.rawMaths, m)
			if f != nil && f.problem != "" && !near {
				problems = append(problems, editor.Diagnostic{Start: m.start, End: m.end, Message: figureProblem(figureInline, f.problem)})
			}
			continue
		}
		font := t.fontOf(m.line)
		color := cInk2
		if font.Size != noteFont.Size || font.Weight != 0 {
			color = cInk
		}
		met := ui.Font{Family: font.Family, Size: font.Size, Weight: font.Weight}.Metrics()
		up, down := f.height*font.Size, max(f.depth*font.Size, 0)
		// 行の中の基準線は、文字の上と下の高さを合わせたものが行の真ん中に来る所にある
		mid := (met.Ascent - met.Descent) / 2
		tall[m.line] = max(tall[m.line], 2*max(up-mid, down+mid)+2*mathGap)
		reps = append(reps, editor.Replacement{Start: m.start, End: m.end, Width: max(f.width*font.Size, 1) + 2*mathSide, Label: m.tex,
			Content: func(el ui.Element, _ editor.Replacement) {
				el.Draw(func(p *ui.Painter, r ui.Rect) {
					f.paint(p, ui.Rect{X: r.X + mathSide, Y: r.Y + r.H/2 + mid - up, W: r.W - 2*mathSide, H: up + down}, color)
				})
			}})
	}
	styles := t.styles
	if len(tall) > 0 {
		styles = slices.Clone(styles)
		for i := range styles {
			st := &styles[i]
			if h := tall[st.Line]; h > st.LineHeight*st.Font.Size {
				st.LineHeight = h / st.Font.Size
			}
			delete(tall, st.Line)
		}
		for line, h := range tall {
			if h > noteLeading*noteFont.Size {
				styles = append(styles, editor.LineStyle{Line: line, LineHeight: h / noteFont.Size})
			}
		}
		slices.SortFunc(styles, func(a, b editor.LineStyle) int { return a.Line - b.Line })
	}
	e.st.SetLineStyles(styles)
	e.st.SetDiagnostics(t.version, problems)
	return reps
}

func sameReplacement(a, b editor.Replacement) bool {
	return a.Start == b.Start && a.End == b.End && a.Text == b.Text && a.Label == b.Label && a.Width == b.Width
}

var spaceWidths = map[editor.Font]float32{}

// spaces は font で width に近い幅になる空白。字下げを空白にしておくと、折り返した行も同じ所から始まる。
func spaces(font editor.Font, width float32) string {
	if font.Family == "" {
		font.Family = noteFont.Family
	}
	w, ok := spaceWidths[font]
	if !ok {
		at := s.Of(s.Font(font.Family), s.FontSize(font.Size))
		if font.Weight != 0 {
			at = s.Of(at, s.FontWeight(font.Weight))
		}
		w = ui.ShapeText("n n", at, 0).Width - ui.ShapeText("nn", at, 0).Width
		spaceWidths[font] = w
	}
	if w <= 0 {
		return " "
	}
	return strings.Repeat(" ", max(1, int(math.Round(float64(width/w)))))
}

func checkLabel(done bool) string {
	if done {
		return "完了"
	}
	return "未完了"
}

// 行の頭の印の、文字との間と大きさ。codePad はコードブロックの地が文字からはみ出す幅、figurePad は数式と図の上下の間、mathSide と mathGap は文中の数式の左右と上下の間。
const (
	leadGap  = 7
	boxSize  = 15.0
	dotSize  = 5.0
	barWidth = 3
	codePad  = 10

	figurePad = 8
	mathSide  = 1
	mathGap   = 3
)

// check はチェックリストの印。クリックすると本文の印を書き換える。
func (e *noteEditor) check(ld *noteLead) func(el ui.Element, r editor.Replacement) {
	done, back := ld.done, ld.end-1-ld.box
	return func(el ui.Element, r editor.Replacement) {
		el.Children(func() {
			ui.Box().Style(checkBox, s.Position(s.Absolute), s.Left(-leadGap-boxSize), s.Top(s.Percent(50)), s.Y(-boxSize/2), s.Width(boxSize), s.Height(boxSize),
				s.Cursor(s.CursorPointer), s.When(func() bool { return done }, checkBoxOn)).KeepFocus().OnClick(func() {
				if e.st.ReadOnly {
					return
				}
				text := "x"
				if done {
					text = " "
				}
				at := r.Start - back + 1
				e.d.buf.Edit(editor.Edit{Start: at, End: at + 1, Text: text})
			}).Children(func() {
				if done {
					ui.Icon(icCheck).Style(s.FontSize(11))
				}
			})
		})
	}
}

// lines は visible にかかる最初と最後の行。r は本文の箱。
func (e *noteEditor) lines(visible, r ui.Rect) (first, last int) {
	n := e.d.buf.LineCount()
	at := func(y float32) int {
		return max(0, sort.Search(n, func(i int) bool { return float32(e.st.LineTop(i)) > y })-1)
	}
	return at(visible.Y - r.Y), at(visible.Y + visible.H - r.Y)
}

// paint はコードの地と、箇条書きの印と引用の線と区切り線。
func (e *noteEditor) paint(p *ui.Painter, r ui.Rect) {
	if e.chase > 0 {
		e.chase--
		e.vs.ctx.Post(e.reveal)
	}
	if e.keepFor > 0 {
		e.keepFor--
		e.vs.ctx.Post(e.settle)
	}
	t := e.d.text
	t.read()
	first, last := e.lines(p.Visible(), r)
	span := func(a, b int) ui.Rect {
		top := float32(e.st.LineTop(a))
		return ui.Rect{X: r.X, Y: r.Y + top, W: r.W, H: float32(e.st.LineTop(b+1)) - top}
	}
	for _, c := range t.codes {
		if c.last < first || c.first > last || c.figure && !e.touches(t.starts[c.first], c.to) {
			continue
		}
		box := span(c.first, c.last)
		if at, ok := e.st.Rect(c.to); ok && c.figure {
			// 描いたものは、この行の高さに入っている
			box.H = r.Y + at.Y + at.H/2 + noteMono.Size*monoLeading/2 - box.Y
		}
		box.W += codePad
		if ld := t.leadAt(c.first); ld != nil {
			box.X, box.W = box.X+ld.width, box.W-ld.width
		}
		p.Fill(ui.Rect{X: box.X - codePad, Y: box.Y, W: box.W + codePad, H: box.H}, cSide, rMd)
	}
	from, to := t.starts[first], t.lineEnd(min(last, len(t.starts)-1))
	chips := t.inline
	for _, m := range e.rawMaths {
		chips = append(chips[:len(chips):len(chips)], [2]int{m.start, m.end})
	}
	for _, c := range chips {
		if c[1] < from || c[0] > to {
			continue
		}
		a, ok1 := e.st.Rect(c[0])
		b, ok2 := e.st.Rect(c[1])
		if !ok1 || !ok2 {
			continue
		}
		for y := a.Y; y <= b.Y+1; y += max(a.H, 1) {
			x0, x1 := float32(0), r.W
			if y <= a.Y+1 {
				x0 = a.X
			}
			if y >= b.Y-1 {
				x1 = b.X
			}
			p.Fill(ui.Rect{X: r.X + x0 - 3, Y: r.Y + y + a.H/2 - 10, W: x1 - x0 + 6, H: 20}, cCard, rSm)
		}
	}
	for _, c := range t.rules {
		if c[1] < from || c[0] > to || e.touches(c[0], c[1]) {
			continue
		}
		if at, ok := e.st.Rect(c[0]); ok {
			p.Fill(ui.Rect{X: r.X + at.X, Y: r.Y + at.Y + at.H/2, W: r.W - at.X, H: 1}, cLineStrong, 0)
		}
	}
	for i := sort.Search(len(t.leads), func(i int) bool { return t.leads[i].line >= first }); i < len(t.leads) && t.leads[i].line <= last; i++ {
		ld := &t.leads[i]
		for _, x := range ld.bars {
			box := span(ld.line, ld.line)
			p.Fill(ui.Rect{X: r.X + x, Y: box.Y, W: barWidth, H: box.H}, cLineStrong, 0)
		}
		if ld.kind == leadPlain || ld.kind == leadTask || e.raw(ld) {
			continue
		}
		at, ok := e.st.Rect(ld.end)
		if !ok {
			continue
		}
		x, y := r.X+at.X-leadGap, r.Y+at.Y+at.H/2
		if ld.kind == leadBullet {
			p.Fill(ui.Rect{X: x - dotSize - 2, Y: y - dotSize/2, W: dotSize, H: dotSize}, cInk3, dotSize/2)
			continue
		}
		l := p.ShapeText(ld.number, s.Of(s.Font(noteFont.Family), s.FontSize(noteFont.Size-1)), 0)
		p.Text(l, x-l.Width, y-l.Height/2, cInk3)
	}
}

func peerColor(p note.Peer) s.Color {
	if c, err := s.ParseHex(p.Color); err == nil {
		return c
	}
	return cFolder
}

// showPeers はほかの参加者の選んでいる範囲に色を付ける。
func (e *noteEditor) showPeers(peers []note.Peer) {
	var marks []editor.TextBackground
	for _, p := range peers {
		if p.Head >= 0 && p.Anchor >= 0 && p.Anchor != p.Head {
			marks = append(marks, editor.TextBackground{Start: min(p.Anchor, p.Head), End: max(p.Anchor, p.Head), Color: peerColor(p).Alpha(0.25)})
		}
	}
	e.st.TextBackgrounds = marks
	e.st.Refresh()
	e.over.Repaint()
}

// paintOver はほかの参加者のカーソルと名前、ファイルをドロップする位置。
func (e *noteEditor) paintOver(p *ui.Painter, r ui.Rect) {
	for _, o := range e.d.peers.Peek() {
		if o.Head < 0 {
			continue
		}
		at, ok := e.st.Rect(o.Head)
		if !ok {
			continue
		}
		c := peerColor(o)
		x, y := r.X+at.X, r.Y+at.Y
		p.Fill(ui.Rect{X: x - 1, Y: y, W: 2, H: at.H}, c, 1)
		l := p.ShapeText(o.Name, s.Of(s.FontSize(10), s.FontWeight(s.Medium)), 0)
		w, h := l.Width+8, l.Height+2
		x = max(r.X, min(x-1, r.X+r.W-w))
		p.Fill(ui.Rect{X: x, Y: y - h + 4, W: w, H: h}, c, rSm)
		p.Text(l, x+4, y-h+5, s.RGBA(255, 255, 255, 1))
	}
	if e.dropAt >= 0 {
		if at, ok := e.st.Rect(e.dropAt); ok {
			p.Fill(ui.Rect{X: r.X + at.X - 1, Y: r.Y + at.Y, W: 2, H: at.H}, cAccent, 1)
		}
	}
}

// pictures は行の下か行の代わりに並べる埋め込み。クリックすると行にカーソルを置き、Ctrl を押しながらなら項目を開く。
// pictures は埋め込みの段。alone は行に埋め込みだけがあるか。
func (e *noteEditor) pictures(el ui.Element, n int, pics []notePic, alone bool, indent float32) {
	// 幅を決めておかないと、編集の部品が高さを測るときに画像の幅の上限（%）が効かない
	el.Style(s.Width(s.Percent(100)), s.Padding(6, 0, 6, indent)).Children(func() {
		e.host.embeds(pics, alone && indent == 0, func() {
			if in := e.insetAt(n); in != nil {
				e.st.Select(in.from, in.from)
				e.focus()
			}
		})
	})
}

// figure は行の代わりか、書いている間はその下に描く数式か図。クリックすると元の文字の終わりにカーソルを置く。
func (e *noteEditor) figure(el ui.Element, n int, in noteInset, writing bool, indent float32) {
	src := func() string {
		e.shown.Get()
		if now := e.insetAt(n); now != nil && now.figure == in.figure {
			return now.src
		}
		return in.src
	}
	el.Style(s.Padding(figurePad, 0, figurePad, indent), s.Cursor(s.CursorText)).Children(func() {
		e.a.figure(in.figure, src, writing).OnPointer(func(ev ui.PointerEvent) {
			if now := e.insetAt(n); ev.Kind == ui.PointerPress && ev.Button == 0 && now != nil {
				e.st.Select(now.body, now.body)
				e.focus()
			}
		})
	})
}

// table は行の代わりに描く表。クリックするとその行のセルにカーソルを置き、Ctrl を押しながらならリンクを開く。
func (e *noteEditor) table(el ui.Element, n int, body string, indent float32) {
	el.Style(s.Padding(6, 0, 6, indent)).Children(func() {
		e.a.noteMarkdown(ui.NewSignal(body), func(dest string) {
			if e.vs.ctx.Modifiers()&ui.Cmd != 0 {
				e.open(dest)
			}
		}, nil)
	})
	e.tables[n] = el
	ui.OnCleanup(func() {
		if e.tables[n] == el {
			delete(e.tables, n)
		}
	})
}

// pressTable は表の上の押下。表の中の文字が押下を受けるので、本文の箱で聞いて、届き終えてからカーソルを移す。
func (e *noteEditor) pressTable(ev ui.InputEvent) {
	if ev.Kind != ui.InputPointerDown || ev.Button != 0 || ev.Mods&ui.Cmd != 0 {
		return
	}
	x, y := e.box.LocalToWindow(ev.X, ev.Y)
	for n, el := range e.tables {
		lx, ly, ok := el.WindowToLocal(x, y)
		if size := el.Bounds(); ok && lx >= 0 && lx < size.W && ly >= 0 && ly < size.H {
			e.vs.ctx.Post(func() { e.enterTable(n, ly/size.H) })
		}
	}
}

// enterTable は n 番目に描いた表の、上から at の割合の行にカーソルを置く。
func (e *noteEditor) enterTable(n int, at float32) {
	in := e.insetAt(n)
	if in == nil || in.table == "" || !e.el.Valid() {
		return
	}
	rows := in.last - in.first
	row := max(0, min(int(at*float32(rows)), rows-1))
	if row > 0 {
		// 見出しの次の行は区切り
		row++
	}
	t := e.d.text
	off, end := t.content(in.first+row), t.lineEnd(in.first+row)
	for off < end && (t.src[off] == '|' || t.src[off] == ' ') {
		off++
	}
	e.st.Select(off, off)
	e.focus()
}

// insetAt は n 番目に描いたものの、今の本文での行。
func (e *noteEditor) insetAt(n int) *noteInset {
	t := e.d.text
	t.read()
	if n >= len(e.faces) || e.faces[n] >= len(t.insets) {
		return nil
	}
	return &t.insets[e.faces[n]]
}

// offsetIn は window の位置の文字。
func (e *noteEditor) offsetIn(at ui.Point) int {
	x, y, _ := e.el.WindowToLocal(at.X, at.Y)
	return e.nearest(ui.Point{X: x, Y: y})
}

// nearest は本文の箱の中の at にいちばん近い文字。
func (e *noteEditor) nearest(at ui.Point) int {
	buf := e.d.buf
	n := buf.LineCount()
	switch {
	case at.Y < 0:
		return 0
	case at.Y >= float32(e.st.LineTop(n)):
		return buf.Len()
	}
	// 行の右の余白では、文字に当たるまで左に寄せる
	for x := min(at.X, e.el.Bounds().W-1); x >= 0; x -= 6 {
		if off, ok := e.st.OffsetAt(ui.Point{X: x, Y: at.Y}); ok {
			return off
		}
	}
	line := max(0, sort.Search(n, func(i int) bool { return float32(e.st.LineTop(i)) > at.Y })-1)
	return buf.Offset(editor.Pos{Line: line})
}

// follow は off のリンクを開く。
func (e *noteEditor) follow(off int) {
	if l, ok := e.d.text.linkAt(off); ok {
		e.open(l.dest)
	}
}

func (e *noteEditor) open(dest string) {
	e.a.openNoteLink(dest, e.vs, func(anchor string) {
		doc := e.d.text.doc
		for i := 1; i < doc.Len(); i++ {
			if b := doc.Block(i); b.Kind == parser.Heading && markdown.Slug(parser.PlainText(doc.Inlines(i))) == strings.ToLower(anchor) {
				e.st.GoTo(e.d.buf.Pos(b.Start))
				return
			}
		}
	})
}

func (e *noteEditor) hover(req editor.HoverRequest) {
	l, ok := e.d.text.linkAt(req.Offset)
	if !ok {
		return
	}
	name := l.dest
	if id, ok := noteTarget(l.dest); ok {
		it := e.d.item(id)
		if it == nil {
			name = "リンク切れ"
		} else {
			name = titleOf(it.Data.Peek())
		}
	}
	e.st.ShowHover(l.start, l.end, "", func() {
		ui.Text(name).Style(s.FontSize(fsMeta), s.TextColor(cInk), s.MaxWidth(360))
		ui.Text("Ctrl を押しながらクリックで開く").Style(s.FontSize(fsTiny), s.TextColor(cMuted))
	})
}

// menuPress は右クリックした所へカーソルを移す。選んでいる範囲の上なら、その範囲を残す。
func (e *noteEditor) menuPress(at ui.Point) {
	e.focus()
	off, sel := e.offsetIn(at), e.st.Selection()
	if off < sel.Start() || off > sel.End() || sel.Anchor == sel.Head {
		e.st.Select(off, off)
	}
}

func (e *noteEditor) contextMenu(m *ui.Menu) {
	if l, ok := e.d.text.linkAt(e.st.Cursor()); ok {
		m.Item("リンクを開く").Shortcut(ui.Cmd, ui.KeyEnter).OnClick(func() { e.open(l.dest) })
		m.Separator()
	}
	none, locked := e.st.Selection().Anchor == e.st.Selection().Head, e.st.ReadOnly
	m.Item("切り取り").Shortcut(ui.Cmd, ui.KeyX).Disabled(none || locked).OnClick(func() { e.st.Run(editor.Cut) })
	m.Item("コピー").Shortcut(ui.Cmd, ui.KeyC).Disabled(none).OnClick(func() { e.st.Run(editor.Copy) })
	m.Item("貼り付け").Shortcut(ui.Cmd, ui.KeyV).Disabled(locked).OnClick(func() {
		if !e.pasteFiles() {
			e.st.Run(editor.Paste)
		}
	})
	m.Separator()
	m.Item("すべて選択").Shortcut(ui.Cmd, ui.KeyA).OnClick(func() { e.st.Run(editor.SelectAll) })
}

const (
	// noteWidth は本文の幅の上限で、noteWide は画像と動画の幅の上限。notePad は左右に、noteTop は上に空ける
	noteWidth = 920
	noteWide  = 1200
	notePad   = 72
	noteTop   = 16
)

// noteColumn は本文を中央に置く段。
var noteColumn = s.Of(s.Width(s.Fill), s.MaxWidth(noteWidth+2*notePad), s.AlignSelf(s.Center), s.Padding(0, notePad))

// noteRoom は本文の幅と、画像と動画に使える幅。
func (vs *viewerState) noteRoom() (text, wide float32) {
	room := max(vs.stage.Get().Width-2*notePad, 0)
	return min(room, noteWidth), min(room, noteWide)
}

// notePaper はノートを出す面。
func (a *App) notePaper(it *Item, body func()) {
	ui.Column().Style(fill, s.Background(cPaper), s.Overflow(s.Clip), ui.Animate(a.cellFly(it.ID))).Children(body)
}

// noteEdit は編集できるノート。開いたときはビューアがキーを受け、本文をクリックすると書き始める。
func (a *App) noteEdit(d *noteDoc, vs *viewerState) {
	e := a.newNoteEditor(d, vs)
	e.page = ui.ScrollView().Style(s.Grow(1), s.MinHeight(0)).TrackScroll(e.reading.scroll)
	e.page.Children(func() {
		e.sheet = ui.Column().Style(s.Padding(noteTop, 0, 0), s.Dynamic(func() s.Attr { return s.MinHeight(e.page.Size().Get().Height) })).Children(func() {
			ui.Column().Style(noteColumn).Children(e.view)
			ui.Box().Style(s.Grow(1), s.MinHeight(72), s.NoShrink(true), s.Cursor(s.CursorText)).OnPress(func(down bool) {
				if down {
					e.st.Select(d.buf.Len(), d.buf.Len())
					e.vs.ctx.Post(e.focus)
				}
			})
		})
	})
	e.acceptFiles(e.page)
	e.host.sounds()
	a.noteStatus(d)
	if a.writing == d.id {
		a.writing = ""
		ui.Watch(d.ready.Get, func(ready, _ bool) {
			if ready {
				vs.ctx.After(32*time.Millisecond, e.focus)
			}
		})
	}
}

func (e *noteEditor) focus() {
	if e.el.Valid() {
		e.el.Focus(ui.FocusOptions{PreventScroll: true})
	}
}

// noteStatus は編集を保存できていないときの知らせ。
func (a *App) noteStatus(d *noteDoc) {
	words := func() string {
		st := d.state.Get()
		switch {
		case st.phase != note.Lost:
			return ""
		case st.problem != "":
			return "保存に失敗しました：" + st.problem
		}
		return "コアに接続できないため、保存を保留しています"
	}
	ui.Show(func() bool { return words() != "" }, func() {
		ui.Row().Style(rowC, s.NoShrink(true), s.Gap(8), s.Padding(8, 16), s.BorderWidth(1, 0, 0), s.BorderColor(cLine), s.Background(cSide), s.FontSize(fsMeta), s.TextColor(cInk2), foldIn).Children(func() {
			ui.Icon(icAlert).Style(s.FontSize(14), s.TextColor(cFolder))
			ui.Text(words).Style(s.Grow(1), s.MinWidth(0))
			ui.Show(func() bool { return d.state.Get().problem != "" }, func() {
				ui.Button("再試行").OnClick(d.join).KeepFocus()
			})
		})
	})
}
