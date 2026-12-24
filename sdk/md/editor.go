package md

import (
	"fmt"
	"slices"
	"sort"
	"strings"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/editor"
	"github.com/egoist/mygo/ui/markdown"
	"github.com/egoist/mygo/ui/markdown/parser"

	"github.com/4OF-fof/patchouli/sdk/kit"
)

// monoLeading はコードの行の高さの、文字の大きさに対する割合。
const monoLeading = 1.7

// Options はアプリごとに違うもの。Text のほかは省ける。
type Options struct {
	Text *Text
	// Label は読み上げに使う名前、Placeholder は本文が空のときに出す文字
	Label, Placeholder string
	// ReadOnly は書けないか
	ReadOnly func() bool
	// Open はリンクを開く。見出しへのリンクは anchor で送る
	Open func(dest string, anchor func(name string))
	// Name はリンクの上に出す名前。nil なら行き先をそのまま出す
	Name func(dest string) string
	// Broken は今リンクが切れている行き先。変わると見た目を付け直す
	Broken func() []string
	// Links は [[ のあとに打った query に合う候補を探して show に渡す。embed なら ![[ で埋め込むもの。返した関数で取り消す。nil なら [[ で候補を出さない
	Links func(query string, embed bool, show func([]Choice)) (cancel func())
	// Embed は埋め込みを並べて描く。wide なら本文の幅を超えてよく、place は元の行にカーソルを置く。nil なら元の文字のまま見せる
	Embed func(pics []Pic, wide bool, place func())
	// Table は表を描くときの、読む表示の指定を作る。リンクは Ctrl を押しながら押したときに Open で開く
	Table func() *markdown.Options
	// Paste は文字でないものを貼り付けたときに呼ぶ。false を返すと、文字として貼り付ける
	Paste func() bool
	// Changed は本文・選択・変換・フォーカスのどれかが変わったときに呼ぶ
	Changed func()
	// Over は本文の上に重ねて描く
	Over func(p *ui.Painter, r ui.Rect)
	// Done は Ctrl+Enter で書き終えたときの動き。nil なら、リンクの上で開く
	Done func()
	// Leave は、書いている途中で画面を外すときにフォーカスを移す。nil ならフォーカスをなくす
	Leave func()
}

func (l *Look) theme(t *ui.Theme) *editor.Theme {
	out := editor.DefaultTheme(t)
	out.Background, out.Text, out.Cursor, out.Selection = s.Transparent, l.Ink2, l.Ink, l.AccentSoft
	out.InactiveSelection, out.MatchingBracket, out.Occurrence = l.Hover, s.Transparent, s.Transparent
	for k, v := range map[editor.TokenKind]editor.TokenStyle{
		editor.TokenPunctuation: {Color: l.Muted},
		editor.TokenHeading:     {Color: l.Ink},
		editor.TokenStrong:      {Color: l.Ink, Bold: true},
		editor.TokenEmphasis:    {Italic: true},
		tokenStrongEm:           {Color: l.Ink, Bold: true, Italic: true},
		editor.TokenDeleted:     {Color: l.Ink3, Strikethrough: true},
		editor.TokenCode:        {Color: l.Ink, Font: l.Mono.Family, SizeScale: 0.88},
		editor.TokenLink:        {Color: l.Accent},
		tokenStrongLink:         {Color: l.Accent, Bold: true},
		editor.TokenInvalid:     {Color: l.Muted, Strikethrough: true},
	} {
		out.Tokens[k] = v
	}
	return out
}

// Editor は Markdown の本文を、読んだときの形のまま書き直せるように出す画面。記号は隠し、カーソルが触れた書式だけ元の文字を見せる。
type Editor struct {
	set  *Set
	look *Look
	o    Options
	ctx  *ui.Context
	text *Text
	st   *editor.State
	// box は本文の箱。エディタの下に地と箇条書きの印を、上の over にほかの参加者のカーソルを描く
	box, el, over ui.Element
	// page は本文を送る部品で、sheet はその中身。見ている行を保つのに使う
	page, sheet ui.Element
	// active は本文にフォーカスがあるか
	active bool
	sels   []editor.Selection
	// head と version は前に見たカーソルと本文の版。chase は動いたカーソルを、描くたびに表示の中へ入れる残りの回数。
	// 離れた行の高さは見積もりで、描いてから決まるので、1 回では届かないことがある
	head    int
	version uint64
	chase   int
	// keep は外の編集を入れる前に表示の上端にあった行の始まりで、keepY はその高さ。keepFor は描くたびに戻す残りの回数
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
	rawMaths []formula

	menu  *picker
	bar   *formatBar
	heads *ui.Signal[[]Head]
}

// Editor は o の本文を書き直す画面を作る。View で置く。
func (st *Set) Editor(o Options) *Editor {
	e := &Editor{set: st, look: st.look, o: o, ctx: ui.Current(), text: o.Text, tables: map[int]ui.Element{}, shown: ui.NewSignal(0), heads: ui.NewSignalFunc[[]Head](nil, slices.Equal)}
	e.menu, e.bar = newPicker(e), newFormatBar(e)
	e.st = &editor.State{
		Buffer: o.Text.buf, Font: st.look.Text, LineHeight: st.look.Leading, Theme: st.look.theme(ui.Untrack(e.ctx.Theme)), Label: o.Label, Placeholder: o.Placeholder,
		SoftWrap: true, FitContent: true, NoScrollbars: true, LineNumbers: editor.LineNumbersOff, GutterPadding: -1, Whitespace: editor.WhitespaceNone,
		NoIndentGuides: true, NoFolding: true, NoActiveLine: true, NoAutoClose: true, NoDefinitionLink: true,
		ReadOnly: ui.Untrack(e.locked), OnInput: e.input, OnDefinition: e.follow, OnHover: e.hover, Bindings: bindings,
	}
	return e
}

func (e *Editor) locked() bool { return e.o.ReadOnly != nil && e.o.ReadOnly() }

// State は中のエディタ。
func (e *Editor) State() *editor.State { return e.st }

// Area は本文の部品。
func (e *Editor) Area() ui.Element { return e.el }

// Heads は本文の見出し。
func (e *Editor) Heads() []Head { return e.heads.Get() }

// Scrolls は本文を送る部品と、その中身を教える。外で本文が変わっても見ている行を動かさないのと、Bring に使う。
func (e *Editor) Scrolls(page, sheet ui.Element) { e.page, e.sheet = page, sheet }

// Bring は本文の at の行を、送る部品の上端から room だけ空けた所に送る。
func (e *Editor) Bring(at int, room float32) {
	if !e.el.Valid() || !e.page.Valid() {
		return
	}
	// 離れた行の高さは描いてから決まるので、外で本文が変わったときと同じ仕組みで合わせ直す
	_, top := e.page.LocalToWindow(0, 0)
	e.keep, e.keepY, e.keepFor = at, top+room, 3
	e.settle()
}

// RepaintOver は Over を描き直す。
func (e *Editor) RepaintOver() { e.over.Repaint() }

// View は本文を置く。高さは本文に合わせるので、送るのは外側。
func (e *Editor) View() {
	e.box = ui.Box().Style(s.Width(s.Fill)).Draw(e.paint).ObserveInput(e.pressTable).Children(func() {
		// 本文より広い画像を切り抜かない
		e.el = editor.View(e.st).Style(s.Width(s.Fill), s.Overflow(s.Visible)).OnMenuPress(e.menuPress).ContextMenu(e.contextMenu)
		e.over = ui.Box().Style(kit.AbsFill).PassThrough(true).Draw(func(p *ui.Painter, r ui.Rect) {
			if e.o.Over != nil {
				e.o.Over(p, r)
			}
		})
		e.menu.view()
		e.bar.view()
	})
	ui.Watch(e.ctx.Theme, func(t, _ *ui.Theme) {
		e.st.Theme = e.look.theme(t)
		e.st.Refresh()
	})
	ui.Watch(e.locked, func(locked, before bool) {
		if before && !locked {
			// 書けるようになるまでに届いた本文のあとにカーソルが残っている
			e.st.Select(0, 0)
		}
		e.st.ReadOnly = locked
		e.st.Refresh()
	})
	ui.WatchFunc(func() struct{} {
		e.st.Version()
		e.st.Selections()
		e.st.Composing()
		e.el.FocusWithin()
		return struct{}{}
	}, func(_, _ struct{}) { e.changed() }, nil)
	ui.Watch(e.set.figs.version.Get, func(_, _ int) {
		if !ui.Untrack(e.st.Composing) {
			e.show()
			e.box.Repaint()
		}
	})
	if e.o.Broken != nil {
		ui.WatchFunc(e.o.Broken, func(_, _ []string) {
			e.text.relink()
			e.show()
			e.el.Repaint()
		}, slices.Equal)
	}
	ui.OnCleanup(func() {
		// エディタは外れたあとにフォーカスを失うと落ちるので、外れる前に移す
		if ui.Untrack(e.el.FocusWithin) {
			if e.o.Leave != nil {
				e.o.Leave()
			} else {
				e.ctx.Blur()
			}
		}
		e.text.editors = slices.DeleteFunc(e.text.editors, func(o *Editor) bool { return o == e })
	})
	e.text.editors = append(e.text.editors, e)
}

// changed は本文・選択・変換・フォーカスのどれかが変わったとき。
func (e *Editor) changed() {
	e.active, e.sels = e.el.FocusWithin(), e.st.Selections()
	composing := e.st.Composing()
	if e.o.Changed != nil {
		e.o.Changed()
	}
	if !composing {
		e.show()
	}
	sel, version := e.st.Selection(), e.text.buf.Version()
	moved := sel.Head != e.head
	if version != e.version {
		moved = version != e.text.remote
	}
	if moved && e.active {
		all := sel.Start() == 0 && sel.End() == e.text.buf.Len() && sel.Start() < sel.End()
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
func (e *Editor) reveal() {
	if at, ok := e.st.Rect(e.st.Cursor()); ok && e.el.Valid() {
		const room = 40
		e.el.Reveal(ui.Rect{X: at.X, Y: at.Y - room, W: 1, H: at.H + 2*room})
		if e.chase > 0 {
			e.box.Repaint()
		}
	}
}

// hold は外の編集 edits を入れる前に、表示の上端の行を覚える。描いたあとに settle が同じ高さへ戻す。
func (e *Editor) hold(edits []editor.Edit) {
	if !e.el.Valid() || !e.page.Valid() {
		return
	}
	if e.keepFor == 0 {
		shown := e.el.Shown()
		n := e.text.buf.LineCount()
		line := sort.Search(n, func(i int) bool { return float32(e.st.LineTop(i)) >= shown.Y })
		if shown.Y <= 0 || line == n {
			return
		}
		e.keep = e.text.buf.Offset(editor.Pos{Line: line})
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

func (e *Editor) settle() {
	if !e.el.Valid() || !e.page.Valid() {
		return
	}
	_, y := e.el.LocalToWindow(0, float32(e.st.LineTop(e.text.buf.Pos(min(e.keep, e.text.buf.Len())).Line)))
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
func (e *Editor) drag() {
	if e.extend != nil {
		return
	}
	e.extend = e.ctx.After(30*time.Millisecond, func() {
		e.extend = nil
		shown := e.el.Shown()
		_, y, ok := e.el.WindowToLocal(e.pointer.X, e.pointer.Y)
		if !e.held || !ok || y >= shown.Y && y <= shown.Y+shown.H {
			return
		}
		e.el.Reveal(ui.Rect{Y: y, W: 1, H: 1})
		e.st.Select(e.st.Selection().Anchor, e.OffsetIn(e.pointer))
		e.drag()
	})
}

// turn は表示の高さの分だけカーソルを動かす。
func (e *Editor) turn(by float32, extend bool) {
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

// touches は from から to にカーソルか選んでいる範囲が触れているか。
func (e *Editor) touches(from, to int) bool {
	return e.active && slices.ContainsFunc(e.sels, func(c editor.Selection) bool { return c.Start() <= to && c.End() >= from })
}

func (e *Editor) raw(ld *lead) bool {
	return (ld.kind == leadNumber || ld.kind == leadTask) && e.touches(ld.mark, ld.markEnd)
}

// show は隠す記号と描いたものを、今のカーソルに合わせる。
func (e *Editor) show() {
	t := e.text
	t.read()
	reps := e.maths()
	var blocks []editor.Block
	var placed []string
	e.faces = e.faces[:0]
	for i := range t.insets {
		in := t.insets[i]
		if len(in.pics) > 0 && e.o.Embed == nil {
			continue
		}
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
			if f := e.set.figs.get(in.figure, in.src); f != nil && f.problem == "" {
				_, b.Height = f.size(in.figure, e.look.Text.Size, 1)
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
				reps = append(reps, editor.Replacement{Start: ld.start, End: ld.mark, Text: e.look.spaces(font, ld.outer)})
			}
		case ld.kind == leadTask:
			reps = append(reps, editor.Replacement{Start: ld.start, End: ld.end - 1, Text: e.look.spaces(font, ld.width)},
				editor.Replacement{Start: ld.end - 1, End: ld.end, Width: 0.1, Interactive: true, Label: checkLabel(ld.done), Content: e.check(ld)})
		default:
			reps = append(reps, editor.Replacement{Start: ld.start, End: ld.end, Text: e.look.spaces(font, ld.width)})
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
	if !slices.Equal(t.heads, e.heads.Peek()) {
		e.heads.Set(slices.Clone(t.heads))
	}
}

// maths は文中の数式を描いたもので置き換え、背の高い数式のある行を高くする。
func (e *Editor) maths() []editor.Replacement {
	t := e.text
	e.rawMaths = e.rawMaths[:0]
	var reps []editor.Replacement
	var problems []editor.Diagnostic
	tall := map[int]float32{}
	for _, m := range t.maths {
		f, near := e.set.figs.get(figureInline, m.tex), e.touches(m.start, m.end)
		if f == nil || f.problem != "" || near {
			e.rawMaths = append(e.rawMaths, m)
			if f != nil && f.problem != "" && !near {
				problems = append(problems, editor.Diagnostic{Start: m.start, End: m.end, Message: figureProblem(figureInline, f.problem)})
			}
			continue
		}
		font := t.fontOf(m.line)
		color := e.look.Ink2
		if font.Size != e.look.Text.Size || font.Weight != 0 {
			color = e.look.Ink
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
			if h > e.look.Leading*e.look.Text.Size {
				styles = append(styles, editor.LineStyle{Line: line, LineHeight: h / e.look.Text.Size})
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
func (e *Editor) check(ld *lead) func(el ui.Element, r editor.Replacement) {
	done, back := ld.done, ld.end-1-ld.box
	return func(el ui.Element, r editor.Replacement) {
		el.Children(func() {
			ui.Box().Style(e.look.Check, s.Position(s.Absolute), s.Left(-leadGap-boxSize), s.Top(s.Percent(50)), s.Y(-boxSize/2), s.Width(boxSize), s.Height(boxSize),
				s.Cursor(s.CursorPointer), s.When(func() bool { return done }, e.look.CheckOn)).KeepFocus().OnClick(func() {
				if e.st.ReadOnly {
					return
				}
				text := "x"
				if done {
					text = " "
				}
				at := r.Start - back + 1
				e.text.buf.Edit(editor.Edit{Start: at, End: at + 1, Text: text})
			}).Children(func() {
				if done {
					ui.Icon(kit.IcCheck).Style(s.FontSize(11))
				}
			})
		})
	}
}

// lines は visible にかかる最初と最後の行。r は本文の箱。
func (e *Editor) lines(visible, r ui.Rect) (first, last int) {
	n := e.text.buf.LineCount()
	at := func(y float32) int {
		return max(0, sort.Search(n, func(i int) bool { return float32(e.st.LineTop(i)) > y })-1)
	}
	return at(visible.Y - r.Y), at(visible.Y + visible.H - r.Y)
}

// paint はコードの地と、箇条書きの印と引用の線と区切り線。
func (e *Editor) paint(p *ui.Painter, r ui.Rect) {
	if e.chase > 0 {
		e.chase--
		e.ctx.Post(e.reveal)
	}
	if e.keepFor > 0 {
		e.keepFor--
		e.ctx.Post(e.settle)
	}
	t := e.text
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
			box.H = r.Y + at.Y + at.H/2 + e.look.Mono.Size*monoLeading/2 - box.Y
		}
		box.W += codePad
		if ld := t.leadAt(c.first); ld != nil {
			box.X, box.W = box.X+ld.width, box.W-ld.width
		}
		p.Fill(ui.Rect{X: box.X - codePad, Y: box.Y, W: box.W + codePad, H: box.H}, e.look.Side, e.look.RadiusMd)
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
			p.Fill(ui.Rect{X: r.X + x0 - 3, Y: r.Y + y + a.H/2 - 10, W: x1 - x0 + 6, H: 20}, e.look.Card, e.look.RadiusSm)
		}
	}
	for _, c := range t.rules {
		if c[1] < from || c[0] > to || e.touches(c[0], c[1]) {
			continue
		}
		if at, ok := e.st.Rect(c[0]); ok {
			p.Fill(ui.Rect{X: r.X + at.X, Y: r.Y + at.Y + at.H/2, W: r.W - at.X, H: 1}, e.look.Line, 0)
		}
	}
	for i := sort.Search(len(t.leads), func(i int) bool { return t.leads[i].line >= first }); i < len(t.leads) && t.leads[i].line <= last; i++ {
		ld := &t.leads[i]
		for _, x := range ld.bars {
			box := span(ld.line, ld.line)
			p.Fill(ui.Rect{X: r.X + x, Y: box.Y, W: barWidth, H: box.H}, e.look.Line, 0)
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
			p.Fill(ui.Rect{X: x - dotSize - 2, Y: y - dotSize/2, W: dotSize, H: dotSize}, e.look.Ink3, dotSize/2)
			continue
		}
		l := p.ShapeText(ld.number, s.Of(s.Font(e.look.Text.Family), s.FontSize(e.look.Text.Size-1)), 0)
		p.Text(l, x-l.Width, y-l.Height/2, e.look.Ink3)
	}
}

// pictures は行の下か行の代わりに並べる埋め込み。クリックすると行にカーソルを置き、Ctrl を押しながらなら項目を開く。
func (e *Editor) pictures(el ui.Element, n int, pics []Pic, alone bool, indent float32) {
	// 幅を決めておかないと、編集の部品が高さを測るときに画像の幅の上限（%）が効かない
	el.Style(s.Width(s.Percent(100)), s.Padding(6, 0, 6, indent)).Children(func() {
		e.o.Embed(pics, alone && indent == 0, func() {
			if in := e.insetAt(n); in != nil {
				e.st.Select(in.from, in.from)
				e.Focus()
			}
		})
	})
}

// figure は行の代わりか、書いている間はその下に描く数式か図。クリックすると元の文字の終わりにカーソルを置く。
func (e *Editor) figure(el ui.Element, n int, in inset, writing bool, indent float32) {
	src := func() string {
		e.shown.Get()
		if now := e.insetAt(n); now != nil && now.figure == in.figure {
			return now.src
		}
		return in.src
	}
	el.Style(s.Padding(figurePad, 0, figurePad, indent), s.Cursor(s.CursorText)).Children(func() {
		e.set.figure(in.figure, src, writing).OnPointer(func(ev ui.PointerEvent) {
			if now := e.insetAt(n); ev.Kind == ui.PointerPress && ev.Button == 0 && now != nil {
				e.st.Select(now.body, now.body)
				e.Focus()
			}
		})
	})
}

// table は行の代わりに描く表。クリックするとその行のセルにカーソルを置き、Ctrl を押しながらならリンクを開く。
func (e *Editor) table(el ui.Element, n int, body string, indent float32) {
	el.Style(s.Padding(6, 0, 6, indent)).Children(func() {
		o := &markdown.Options{}
		if e.o.Table != nil {
			o = e.o.Table()
		}
		o.OnLink = func(dest string) bool {
			if e.ctx.Modifiers()&ui.Cmd != 0 {
				e.Open(dest)
			}
			return true
		}
		e.set.View(func() string { return body }, o)
	})
	e.tables[n] = el
	ui.OnCleanup(func() {
		if e.tables[n] == el {
			delete(e.tables, n)
		}
	})
}

// pressTable は表の上の押下。表の中の文字が押下を受けるので、本文の箱で聞いて、届き終えてからカーソルを移す。
func (e *Editor) pressTable(ev ui.InputEvent) {
	if ev.Kind != ui.InputPointerDown || ev.Button != 0 || ev.Mods&ui.Cmd != 0 {
		return
	}
	x, y := e.box.LocalToWindow(ev.X, ev.Y)
	for n, el := range e.tables {
		lx, ly, ok := el.WindowToLocal(x, y)
		if size := el.Bounds(); ok && lx >= 0 && lx < size.W && ly >= 0 && ly < size.H {
			e.ctx.Post(func() { e.enterTable(n, ly/size.H) })
		}
	}
}

// enterTable は n 番目に描いた表の、上から at の割合の行にカーソルを置く。
func (e *Editor) enterTable(n int, at float32) {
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
	t := e.text
	off, end := t.content(in.first+row), t.lineEnd(in.first+row)
	for off < end && (t.src[off] == '|' || t.src[off] == ' ') {
		off++
	}
	e.st.Select(off, off)
	e.Focus()
}

// insetAt は n 番目に描いたものの、今の本文での行。
func (e *Editor) insetAt(n int) *inset {
	t := e.text
	t.read()
	if n >= len(e.faces) || e.faces[n] >= len(t.insets) {
		return nil
	}
	return &t.insets[e.faces[n]]
}

// OffsetIn は window の位置の文字。
func (e *Editor) OffsetIn(at ui.Point) int {
	x, y, _ := e.el.WindowToLocal(at.X, at.Y)
	return e.nearest(ui.Point{X: x, Y: y})
}

// nearest は本文の箱の中の at にいちばん近い文字。
func (e *Editor) nearest(at ui.Point) int {
	buf := e.text.buf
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
func (e *Editor) follow(off int) {
	if l, ok := e.text.linkAt(off); ok {
		e.Open(l.dest)
	}
}

// Open は dest のリンクを開く。見出しへのリンクは、その見出しに送る。
func (e *Editor) Open(dest string) {
	if e.o.Open == nil {
		return
	}
	e.o.Open(dest, func(anchor string) {
		doc := e.text.doc
		for i := 1; i < doc.Len(); i++ {
			if b := doc.Block(i); b.Kind == parser.Heading && markdown.Slug(parser.PlainText(doc.Inlines(i))) == strings.ToLower(anchor) {
				e.st.GoTo(e.text.buf.Pos(b.Start))
				return
			}
		}
	})
}

func (e *Editor) hover(req editor.HoverRequest) {
	l, ok := e.text.linkAt(req.Offset)
	if !ok {
		return
	}
	name := l.dest
	if e.o.Name != nil {
		name = e.o.Name(l.dest)
	}
	e.st.ShowHover(l.start, l.end, "", func() {
		ui.Text(name).Style(s.FontSize(e.look.Small), s.TextColor(e.look.Ink), s.MaxWidth(360))
		ui.Text("Ctrl を押しながらクリックで開く").Style(s.FontSize(e.look.Tiny), s.TextColor(e.look.Muted))
	})
}

// menuPress は右クリックした所へカーソルを移す。選んでいる範囲の上なら、その範囲を残す。
func (e *Editor) menuPress(at ui.Point) {
	e.Focus()
	off, sel := e.OffsetIn(at), e.st.Selection()
	if off < sel.Start() || off > sel.End() || sel.Anchor == sel.Head {
		e.st.Select(off, off)
	}
}

func (e *Editor) contextMenu(m *ui.Menu) {
	if l, ok := e.text.linkAt(e.st.Cursor()); ok {
		m.Item("リンクを開く").Shortcut(ui.Cmd, ui.KeyEnter).OnClick(func() { e.Open(l.dest) })
		m.Separator()
	}
	none, locked := e.st.Selection().Anchor == e.st.Selection().Head, e.st.ReadOnly
	m.Item("切り取り").Shortcut(ui.Cmd, ui.KeyX).Disabled(none || locked).OnClick(func() { e.st.Run(editor.Cut) })
	m.Item("コピー").Shortcut(ui.Cmd, ui.KeyC).Disabled(none).OnClick(func() { e.st.Run(editor.Copy) })
	m.Item("貼り付け").Shortcut(ui.Cmd, ui.KeyV).Disabled(locked).OnClick(func() {
		if e.o.Paste == nil || !e.o.Paste() {
			e.st.Run(editor.Paste)
		}
	})
	m.Separator()
	m.Item("すべて選択").Shortcut(ui.Cmd, ui.KeyA).OnClick(func() { e.st.Run(editor.SelectAll) })
}

// Focus は本文にフォーカスを移す。
func (e *Editor) Focus() {
	if e.el.Valid() {
		e.el.Focus(ui.FocusOptions{PreventScroll: true})
	}
}

// End は本文の終わりから書き始める。
func (e *Editor) End() {
	n := e.text.buf.Len()
	e.st.Select(n, n)
	e.ctx.Post(e.Focus)
}
