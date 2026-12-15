package main

import (
	"strings"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

var (
	// inlineBox は出している文字と入力で同じ余白と枠。入れ替わっても文字が動かないようにする
	inlineBox  = s.Of(s.Padding(2, 6), s.Margin(-3, -7), s.Radius(rMd), s.BorderWidth(1), s.BorderColor(s.Transparent))
	inlineFace = s.Of(inlineBox, s.Cursor(s.CursorText), s.Hover(s.Background(cHover)), faceMotion)
	inlineEdit = s.Of(inlineBox, s.MinHeight(0), s.MinWidth(0), s.Background(cPaper), s.BorderColor(cLineStrong))
)

// inlineText はその場で書き換える文字。クリックか Enter で入力に変わり、フォーカスが外れたら保存し、Esc でやめる。
type inlineText struct {
	label string
	empty string
	value func() string
	save  func(string)
	// must なら空にできない。空で終えたら元のままにする
	must bool
	// lines なら Enter で改行し、Ctrl+Enter で保存する。でなければ Enter で保存する
	lines bool
	look  s.Attr
}

// draft は入力中の文字。Enter かフォーカスが外れたときに保存し、Esc で捨てる。どの順に起きても終えるのは 1 度だけにする。
type draft struct {
	text *ui.Signal[string]
	// lines なら Enter は改行で、Ctrl+Enter で保存する
	lines bool
	save  func(string)
	// close は入力を閉じる。キーで終えたときだけ byKey が true
	close func(byKey bool)
	done  bool
}

func newDraft(text string, lines bool, save func(string), close func(byKey bool)) *draft {
	d := &draft{text: ui.NewSignal(text), lines: lines, save: save, close: close}
	ui.OnCleanup(func() { d.finish(true) })
	return d
}

func (d *draft) finish(keep bool) {
	if d.done {
		return
	}
	d.done = true
	if !keep {
		return
	}
	v := d.text.Peek()
	if !d.lines {
		v = strings.Join(strings.FieldsFunc(v, func(r rune) bool { return r == '\n' || r == '\r' }), " ")
	}
	d.save(strings.TrimSpace(v))
}

func (d *draft) key(k ui.TextKey) bool {
	switch {
	case k.Key == ui.KeyEscape:
		d.finish(false)
	case k.Key == ui.KeyEnter && (!d.lines || k.Mods&ui.Cmd != 0):
		d.finish(true)
	default:
		return false
	}
	d.close(true)
	return true
}

func (d *draft) focus(on bool) {
	if !on {
		d.finish(true)
		d.close(false)
	}
}

func (a *App) inline(t inlineText) {
	// 保存した文字を、コアの知らせが届くまで先に出しておく
	ahead := ui.NewSignal("")
	waiting := ui.NewSignal(false)
	ui.Watch(t.value, func(_, _ string) { waiting.Set(false) })
	shown := func() string {
		if v := t.value(); !waiting.Get() {
			return v
		}
		return ahead.Get()
	}
	save := func(v string) {
		if v == ui.Untrack(t.value) || v == "" && t.must {
			return
		}
		ahead.Set(v)
		waiting.Set(true)
		// 断られたときは知らせが届かないので、今の値に戻す
		a.ctx.After(2*time.Second, func() { waiting.Set(false) })
		t.save(v)
	}
	editing := ui.NewSignal(false)
	byKey := false
	var face ui.Element
	ui.Show(editing, func() {
		d := newDraft(ui.Untrack(t.value), t.lines, save, func(ended bool) {
			editing.Set(false)
			if !ended {
				return
			}
			a.ctx.After(16*time.Millisecond, func() {
				if byKey && face.Valid() {
					face.Focus()
				} else {
					a.refocus()
				}
			})
		})
		in := ui.TextArea(d.text).Lines(1, 12).OnTextKey(d.key)
		in.Label(t.label).Style(inlineEdit, t.look).OnFocus(d.focus)
		if end := len([]rune(d.text.Peek())); t.lines {
			in.SetTextSelection(end, end)
		} else {
			in.SetTextSelection(0, end)
		}
		in.Focus()
	}, func() {
		face = ui.Box().Style(inlineFace).Label(t.label)
		face.OnClick(func() {
			byKey = ui.Untrack(face.FocusVisible)
			editing.Set(true)
		}).Children(func() {
			ui.Text(func() string {
				if v := shown(); v != "" {
					return v
				}
				return t.empty
			}).Style(t.look, s.When(func() bool { return shown() == "" }, s.TextColor(cFaint)))
		})
	})
}

// refocus は書き換えを終えたあとに、矢印などのキーを一覧かビューアへ戻す。
func (a *App) refocus() {
	el := a.gridEl
	if a.viewer.Peek() != "" {
		el = a.viewerEl
	}
	if el.Valid() {
		el.Focus()
	}
}
