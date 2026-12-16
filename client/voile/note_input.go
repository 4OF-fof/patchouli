package main

import (
	"encoding/base64"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/editor"
	"github.com/egoist/mygo/ui/markdown/parser"

	"github.com/4OF-fof/patchouli/sdk/go/core"
)

// noteBindings はコードのためのキーの割り当てのうち、本文では使わないものを外す。
var noteBindings = []editor.Binding{
	{Mods: ui.Cmd, Key: ui.KeySlash, Command: editor.NoCommand},
	{Mods: ui.Cmd, Key: ui.KeyK, Command: editor.NoCommand},
	{Mods: ui.Cmd | ui.Shift, Key: ui.KeyA, Command: editor.NoCommand},
	{Mods: ui.Cmd | ui.Shift, Key: ui.KeyBracketLeft, Command: editor.NoCommand},
	{Mods: ui.Cmd | ui.Shift, Key: ui.KeyBracketRight, Command: editor.NoCommand},
	{Mods: ui.Alt, Key: ui.KeyZ, Command: editor.NoCommand},
}

// input はエディタより先に入力を受ける。true を返すとエディタには渡らない。
func (e *noteEditor) input(ev editor.InputEvent) bool {
	switch ev.Kind {
	case editor.InputPointerDown, editor.InputPointerUp:
		e.held = ev.Kind == editor.InputPointerDown && ev.Button == 0
		// 選んでいる間はバーを重ねず、離してから出す
		e.vs.ctx.Post(e.bar.follow)
	case editor.InputPointerMove:
		if e.held {
			e.pointer.X, e.pointer.Y = e.el.LocalToWindow(ev.X, ev.Y)
			e.drag()
		}
	case editor.InputText:
		e.menu.typed(ev.Text)
	case editor.InputKeyDown:
		return e.key(ev)
	}
	return false
}

func (e *noteEditor) key(ev editor.InputEvent) bool {
	if e.menu.key(ev) {
		return true
	}
	type key struct {
		mods ui.Modifiers
		key  ui.Key
	}
	k := key{ev.Mods, ev.Key}
	switch k {
	case key{ui.Cmd, ui.KeyEnter}:
		l, ok := e.d.text.linkAt(e.st.Cursor())
		if ok {
			e.open(l.dest)
		}
		return ok
	case key{0, ui.KeyPageUp}, key{ui.Shift, ui.KeyPageUp}:
		e.turn(-1, ev.Mods != 0)
		return true
	case key{0, ui.KeyPageDown}, key{ui.Shift, ui.KeyPageDown}:
		e.turn(1, ev.Mods != 0)
		return true
	}
	if e.st.ReadOnly {
		return false
	}
	switch k {
	case key{ui.Cmd, ui.KeyB}:
		e.wrap("**")
	case key{ui.Cmd, ui.KeyI}:
		e.wrap("*")
	case key{ui.Cmd, ui.KeyE}:
		e.wrap("`")
	case key{ui.Cmd | ui.Alt, ui.KeyX}:
		e.wrap("~~")
	case key{ui.Cmd, ui.KeySlash}:
		e.menu.openSlash()
	case key{ui.Cmd, ui.KeyV}, key{ui.Shift, ui.KeyInsert}:
		return e.pasteFiles()
	case key{0, ui.KeyEnter}:
		return e.enter()
	case key{0, ui.KeyBackspace}:
		return e.backspace()
	case key{0, ui.KeyTab}:
		return e.tab(true)
	case key{ui.Shift, ui.KeyTab}:
		return e.tab(false)
	default:
		return false
	}
	return true
}

// caret は何も選んでいないときのカーソルの位置。
func (e *noteEditor) caret() (off int, ok bool) {
	sels := e.st.Selections()
	return sels[0].Head, len(sels) == 1 && sels[0].Anchor == sels[0].Head
}

func (e *noteEditor) edit(caret int, edits ...editor.Edit) {
	e.d.buf.Edit(edits...)
	e.st.Select(caret, caret)
}

// wrap は選んだ文字を mark で囲む。すでに囲まれていれば外す。
func (e *noteEditor) wrap(mark string) {
	t, n := e.d.text, len(mark)
	sel := e.st.Selection()
	from, to := sel.Start(), sel.End()
	if f, ok := t.formatAt(from, to, mark); ok {
		e.d.buf.Edit(editor.Edit{Start: f.start, End: f.start + n}, editor.Edit{Start: f.end - n, End: f.end})
		return
	}
	text := e.d.buf.Slice(from, to)
	if inner := strings.TrimSpace(text); inner != "" {
		from += strings.Index(text, inner)
		to = from + len(inner)
	}
	e.d.buf.Edit(editor.Edit{Start: from, End: from, Text: mark}, editor.Edit{Start: to, End: to, Text: mark})
	e.st.Select(from+n, to+n)
}

// nextLead は次の行に続ける頭の印。
func (t *noteText) nextLead(ld *noteLead) string {
	if ld.kind == leadPlain {
		return t.src[ld.start:ld.end]
	}
	head, mark := t.src[ld.start:ld.mark], t.src[ld.mark:ld.markEnd]
	switch ld.kind {
	case leadTask:
		return head + t.src[ld.mark:ld.box] + "[ ] "
	case leadNumber:
		if n, err := strconv.Atoi(mark[:len(mark)-1]); err == nil {
			mark = strconv.Itoa(n+1) + mark[len(mark)-1:]
		}
	}
	return head + mark + t.src[ld.markEnd:ld.end]
}

// itemOf は line から始まる、いちばん内側の項目の番号。
func (t *noteText) itemOf(line int) int {
	for p := t.owner[line]; p > 0; p = t.doc.Block(p).Parent {
		if b := t.doc.Block(p); b.Kind == parser.Item && b.Start >= t.starts[line] {
			return p
		}
	}
	return 0
}

// outer は line の印を 1 段外側にしたもの。箇条書きなら外側の項目の印、引用なら > を 1 つ減らしたもので、外側がなければ空。
func (t *noteText) outer(line int, ld *noteLead) string {
	if ld.kind == leadPlain {
		lead := strings.TrimRight(t.src[ld.start:ld.end], " \t")
		if rest, ok := strings.CutSuffix(lead, ">"); ok {
			return rest
		}
		return ""
	}
	p := t.owner[line]
	if item := t.itemOf(line); item > 0 {
		p = t.doc.Block(item).Parent
	}
	for ; p > 0; p = t.doc.Block(p).Parent {
		switch b := t.doc.Block(p); b.Kind {
		case parser.Item:
			if up := t.leadAt(t.lineOf(b.Start)); up != nil {
				return t.nextLead(up)
			}
		case parser.Quote:
			return t.src[ld.start:ld.mark]
		}
	}
	return ""
}

// enter は箇条書きと引用を次の行に続ける。空の項目では 1 段外側に抜ける。
func (e *noteEditor) enter() bool {
	off, ok := e.caret()
	t := e.d.text
	t.read()
	if !ok || t.codeAt(off) {
		return false
	}
	line := t.lineOf(off)
	ld := t.leadAt(line)
	if ld == nil || off < ld.end {
		return false
	}
	if strings.TrimSpace(t.src[ld.end:t.lineEnd(line)]) == "" {
		lead := t.outer(line, ld)
		e.edit(ld.start+len(lead), editor.Edit{Start: ld.start, End: t.lineEnd(line), Text: lead})
		return true
	}
	e.st.Insert("\n" + t.nextLead(ld))
	return true
}

// backspace は行の頭の印のすぐ後ろで、印だけを消す。
func (e *noteEditor) backspace() bool {
	off, ok := e.caret()
	t := e.d.text
	t.read()
	if !ok {
		return false
	}
	ld := t.leadAt(t.lineOf(off))
	if ld == nil || off != ld.end {
		return false
	}
	at := ld.mark
	if ld.kind == leadPlain {
		at = ld.start + len(t.outer(ld.line, ld))
	}
	e.edit(at, editor.Edit{Start: at, End: ld.end})
	return true
}

// tab は箇条書きの段を変える。表の元の文字ではセルを移る。
func (e *noteEditor) tab(in bool) bool {
	t := e.d.text
	t.read()
	sel := e.st.Selection()
	if at, ok := t.cell(sel.Head, in); ok {
		e.st.Select(at, at)
		return true
	}
	first, last := t.lineOf(sel.Start()), t.lineOf(sel.End())
	var edits []editor.Edit
	found := false
	for k := first; k <= last; k++ {
		item, end := t.itemOf(k), k
		switch {
		case item > 0:
			end = t.lineOf(max(t.doc.Block(item).Start, t.doc.Block(item).End-1))
		case !t.dashes[k]:
			continue
		}
		found = true
		edits = append(edits, t.shift(k, end, in)...)
		k = max(k, end)
	}
	e.d.buf.Edit(edits...)
	return found
}

// shift は first から last までの行にある項目を、前の項目の中に入れるか、外側の項目と同じ段に出す。
func (t *noteText) shift(first, last int, in bool) []editor.Edit {
	ld := t.leadAt(first)
	if ld == nil {
		return nil
	}
	at, n := ld.mark-ld.start, 0
	for k := first - 1; k >= 0; k-- {
		up := t.leadAt(k)
		if up == nil || up.kind == leadPlain || up.outer > ld.outer {
			continue
		}
		col := up.mark - up.start
		if in && up.outer == ld.outer {
			n = max(0, col+t.pad(up)-at)
		}
		if !in && up.outer < ld.outer {
			at, n = col, at-col
		} else if !in {
			continue
		}
		break
	}
	if n <= 0 {
		return nil
	}
	var out []editor.Edit
	for k := first; k <= last; k++ {
		from := t.starts[k] + at
		if from > t.lineEnd(k) || strings.TrimSpace(t.src[t.starts[k]:t.lineEnd(k)]) == "" {
			continue
		}
		if in {
			out = append(out, editor.Edit{Start: from, End: from, Text: strings.Repeat(" ", n)})
			continue
		}
		to := from
		for to < from+n && to < t.lineEnd(k) && t.src[to] == ' ' {
			to++
		}
		out = append(out, editor.Edit{Start: from, End: to})
	}
	return out
}

// pad は項目の印から中身までの幅。
func (t *noteText) pad(ld *noteLead) int {
	if ld.kind == leadTask {
		return ld.box - ld.mark
	}
	return ld.end - ld.mark
}

// cell は off のある表の、次か前のセルの始まり。
func (t *noteText) cell(off int, next bool) (int, bool) {
	i := slices.IndexFunc(t.insets, func(in noteInset) bool { return in.table != "" && in.from <= off && off <= in.to })
	if i < 0 {
		return 0, false
	}
	in := t.insets[i]
	var cells []int
	for k := in.first; k <= in.last; k++ {
		if k == in.first+1 {
			continue
		}
		at, end := t.content(k), t.lineEnd(k)
		row := strings.TrimRight(t.src[at:end], " \t")
		for p := 0; p < len(row)-1; p++ {
			if row[p] != '|' || p > 0 && row[p-1] == '\\' {
				continue
			}
			c := at + p + 1
			if c < end && t.src[c] == ' ' {
				c++
			}
			cells = append(cells, c)
		}
	}
	if next {
		for _, c := range cells {
			if c > off {
				return c, true
			}
		}
		return off, true
	}
	for _, c := range slices.Backward(cells) {
		if c < off {
			return c, true
		}
	}
	return off, true
}

var linePrefix = regexp.MustCompile(`^(\s*)(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)?`)

// setPrefix はカーソルの行の頭の記号を置き換える。
func (e *noteEditor) setPrefix(prefix string) {
	t := e.d.text
	t.read()
	line := t.lineOf(e.st.Cursor())
	at, end := t.starts[line], t.lineEnd(line)
	m := linePrefix.FindStringSubmatchIndex(t.src[at:end])
	e.edit(end-(m[1]-m[3])+len(prefix), editor.Edit{Start: at + m[3], End: at + m[1], Text: prefix})
}

// insertBlock はカーソルの行が空ならそこに、空でなければ次の段落として text を入れる。caret は text の中のカーソルの位置。
func (e *noteEditor) insertBlock(text string, caret int) {
	t := e.d.text
	t.read()
	line := t.lineOf(e.st.Cursor())
	from, end := t.starts[line], t.lineEnd(line)
	head := ""
	if strings.TrimSpace(t.src[from:end]) != "" {
		from, head = end, "\n\n"
	}
	if end+1 < len(t.src) && t.src[end+1] != '\n' {
		text += "\n"
	}
	e.edit(from+len(head)+caret, editor.Edit{Start: from, End: end, Text: head + text})
}

var labelEscaper = strings.NewReplacer(`\`, `\\`, `[`, `\[`, `]`, `\]`)

// noteRef は項目へのリンクか埋め込みの書き方。
func noteRef(d core.Item, embed bool) string {
	mark := ""
	if embed {
		mark = "!"
	}
	return mark + "[" + labelEscaper.Replace(d.Name) + "](" + noteScheme + d.ID + ")"
}

// pasteFiles はクリップボードに文字がなく、ファイルか画像があるときに取り込んで入れる。
func (e *noteEditor) pasteFiles() bool {
	if text, err := mygo.Clipboard.ReadFormat(transfer.Text); err == nil && len(text) > 0 {
		return false
	}
	if paths, err := mygo.Clipboard.ReadFiles(); err == nil && len(paths) > 0 {
		e.importFiles(paths)
		return true
	}
	png, err := mygo.Clipboard.ReadFormat(transfer.PNG)
	if err != nil || len(png) == 0 {
		return false
	}
	params := map[string]any{"name": clipboardName(), "data": base64.StdEncoding.EncodeToString(png)}
	e.importItems("クリップボードの画像を取り込んでいます", func(p map[string]any) ([]core.Item, error) {
		p["name"], p["data"] = params["name"], params["data"]
		var it core.Item
		err := e.a.call("items.importData", p, &it)
		return []core.Item{it}, err
	})
	return true
}

// importFiles は paths を取り込んで入れる。ライブラリにあるファイルは取り込み直さず、その項目を入れる。
func (e *noteEditor) importFiles(paths []string) {
	var own []*Item
	if l := e.a.lib(e.d.lib); l != nil {
		for _, it := range l.items {
			if slices.Contains(paths, it.Data.Peek().FilePath) {
				own = append(own, it)
			}
		}
	}
	slices.SortFunc(own, func(a, b *Item) int {
		return slices.Index(paths, a.Data.Peek().FilePath) - slices.Index(paths, b.Data.Peek().FilePath)
	})
	if len(own) == len(paths) {
		e.insertItems(own)
		return
	}
	rest := slices.DeleteFunc(slices.Clone(paths), func(p string) bool {
		return slices.ContainsFunc(own, func(it *Item) bool { return it.Data.Peek().FilePath == p })
	})
	e.importItems(importingFiles(len(rest)), func(p map[string]any) ([]core.Item, error) {
		p["paths"] = rest
		var r core.Imported
		err := e.a.call("items.import", p, &r)
		if err == nil && r.Canceled {
			return nil, errCanceled
		}
		for _, it := range own {
			r.Items = append(r.Items, it.Data.Peek())
		}
		return r.Items, err
	})
}

// insertItems はライブラリにある項目をカーソルの位置に入れる。
func (e *noteEditor) insertItems(items []*Item) {
	var got []core.Item
	for _, it := range items {
		if it.Lib == e.d.lib && it.ID != e.d.id && !it.Trashed {
			got = append(got, it.Data.Peek())
		}
	}
	e.insertRefs(got)
}

// insertRefs は画像・動画・音声を埋め込み、ほかをリンクとして入れる。
func (e *noteEditor) insertRefs(items []core.Item) {
	if len(items) == 0 || e.d.closing {
		return
	}
	refs := make([]string, len(items))
	for i, d := range items {
		k := kindOf(d)
		refs[i] = noteRef(d, k == KindImage || k == KindVideo || k == KindAudio)
	}
	e.st.Insert(strings.Join(refs, " "))
	e.focus()
}

// importItems はノートと同じフォルダに取り込み、カーソルの位置に入れる。
func (e *noteEditor) importItems(busy string, send func(params map[string]any) ([]core.Item, error)) {
	a, d := e.a, e.d
	it := d.item(d.id)
	if it == nil {
		return
	}
	folder := it.Data.Peek().Folder
	a.busy.Set(busy)
	var got []core.Item
	go a.confirmed(func(purge bool) (err error) {
		got, err = send(withFolder(map[string]any{"library": d.lib, "purgeTrashed": purge}, folder))
		return err
	}, func(err error) {
		a.busy.Set("")
		if err != nil {
			a.fail("取り込みに失敗しました", err)
			return
		}
		if len(got) == 0 {
			e.vs.ctx.Toast("取り込んだ項目はありません")
			return
		}
		a.applyChanged(d.lib, core.Changed{Items: got})
		e.insertRefs(got)
	})
}

// acceptFiles は page にドロップしたファイルを、ポインターの位置に取り込む。
func (e *noteEditor) acceptFiles(page ui.Element) {
	mark := func(off int) {
		e.dropAt = off
		e.over.Repaint()
	}
	// ドロップの前に、ドラッグが外れた知らせが来る
	last := 0
	page.OnFileDragOver(func(on bool) {
		if !on {
			mark(-1)
		}
	}).OnFileDragMove(func(at ui.Point) {
		if !e.st.ReadOnly {
			last = e.offsetIn(at)
			mark(last)
		}
	}).OnFileDrop(func(files []string) {
		mark(-1)
		if e.st.ReadOnly || len(files) == 0 {
			return
		}
		at := min(last, e.d.buf.Len())
		e.st.Select(at, at)
		if items := e.a.dragging; items != nil {
			e.insertItems(items)
			return
		}
		e.importFiles(files)
	}).OnDataDrop(transfer.DropOptions{Formats: []transfer.Format{itemsFormat}}, func(d transfer.Drop) {
		// ノートだけのドラッグにはファイルがない。落とした位置は届かないので、カーソルの位置に入れる
		if !e.st.ReadOnly {
			e.insertItems(e.a.droppedItems(d))
		}
	})
}

// createNote は見ている場所に空のノートを作り、ビューアで開いて書き始める。
func (a *App) createNote() {
	lib, folder := a.importPlace()
	if lib == "" || a.where.Peek().Kind == PlaceTrash || a.phase.Peek() != PhaseReady {
		return
	}
	var it core.Item
	go a.confirmed(func(purge bool) error {
		return a.call("notes.create", withFolder(map[string]any{"library": lib, "purgeTrashed": purge}, folder), &it)
	}, func(err error) {
		if err != nil {
			a.fail("ノートの作成に失敗しました", err)
			return
		}
		a.pushUndo(lib, func() error {
			return a.call("items.delete", map[string]any{"library": lib, "ids": []string{it.ID}}, nil)
		})
		a.applyChanged(lib, core.Changed{Items: []core.Item{it}})
		if a.where.Peek().Lib == lib {
			a.writing = it.ID
			a.openViewer(it.ID)
		}
	})
}

func clipboardName() string {
	return "クリップボード " + time.Now().Format("2006-01-02 15-04-05") + ".png"
}
