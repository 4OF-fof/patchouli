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
	// shown は値から出しておく文字を作る。省くと値のまま
	shown func(v string) string
	save  func(string)
	// must なら空にできない。空で終えたら元のままにする
	must bool
	// lines なら Enter で改行し、Ctrl+Enter で保存する。でなければ Enter で保存する
	lines bool
	look  s.Attr
}

func (a *App) inline(t inlineText) {
	// 保存した文字を、コアの知らせが届くまで先に出しておく
	ahead := ui.NewSignal("")
	waiting := ui.NewSignal(false)
	ui.Watch(t.value, func(_, _ string) { waiting.Set(false) })
	shown := func() string {
		v := t.value()
		if waiting.Get() {
			v = ahead.Get()
		}
		if v != "" && t.shown != nil {
			return t.shown(v)
		}
		return v
	}
	save := func(v string) {
		if !t.lines {
			v = strings.Join(strings.FieldsFunc(v, func(r rune) bool { return r == '\n' || r == '\r' }), " ")
		}
		if v = strings.TrimSpace(v); v == ui.Untrack(t.value) || v == "" && t.must {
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
		draft := ui.NewSignal(ui.Untrack(t.value))
		done := false
		finish := func(keep bool) {
			if done {
				return
			}
			done = true
			if keep {
				save(draft.Peek())
			}
		}
		close := func(keep bool) {
			finish(keep)
			editing.Set(false)
			a.ctx.After(16*time.Millisecond, func() {
				if byKey && face.Valid() {
					face.Focus()
				} else {
					a.refocus()
				}
			})
		}
		in := ui.TextArea(draft).Lines(1, 12).OnTextKey(func(k ui.TextKey) bool {
			switch {
			case k.Key == ui.KeyEscape:
				close(false)
			case k.Key == ui.KeyEnter && (!t.lines || k.Mods&ui.Cmd != 0):
				close(true)
			default:
				return false
			}
			return true
		})
		in.Label(t.label).Style(inlineEdit, t.look).OnFocus(func(on bool) {
			if !on {
				finish(true)
				editing.Set(false)
			}
		})
		ui.OnCleanup(func() { finish(true) })
		if end := len([]rune(draft.Peek())); t.lines {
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
