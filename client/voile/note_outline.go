package main

import (
	"slices"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown"
	"github.com/egoist/mygo/ui/markdown/parser"

	"github.com/4OF-fof/patchouli/sdk/kit"
)

// noteHead はノートの見出し。at は本文での始まりで、line はその行。
type noteHead struct {
	level, at, line int
	name            string
}

// noteOutline は出しているノートの見出し。at は読んでいる所の見出しの番号で、わからなければ -1。jump はその見出しまで送る。
type noteOutline struct {
	id    string
	heads func() []noteHead
	at    func() int
	jump  func(i int)
}

// tell は出しているあいだ o を右の列に見せる。
func (vs *viewerState) tell(o *noteOutline) {
	ui.Watch(func() *noteOutline { return o }, func(o, _ *noteOutline) { vs.outline.Set(o) })
	ui.OnCleanup(func() {
		if vs.outline.Peek() == o {
			vs.outline.Set(nil)
		}
	})
}

const (
	// headReach は、上の端からここまでに来た見出しを読んでいる所とみなす高さ
	headReach = 80
	// headRoom は送った見出しの上に空ける高さ
	headRoom = 8
)

// noteReading は編集できるノートの見出しと、読んでいる所。
type noteReading struct {
	e     *noteEditor
	heads *ui.Signal[[]noteHead]
	at    *ui.Signal[int]
	// scroll は本文を送った位置
	scroll *ui.ScrollState
	// jumped は押して送った見出し。終わりの近くの見出しは上の端まで来ないので、landed の位置から動くまではこれを読んでいる所とする
	jumped int
	landed float32
	land   func()
}

func newNoteReading(e *noteEditor) *noteReading {
	return &noteReading{
		e: e, heads: ui.NewSignalFunc[[]noteHead](nil, slices.Equal), at: ui.NewSignal(0), scroll: ui.NewScrollState(),
		jumped: -1, land: func() {},
	}
}

func (r *noteReading) view() {
	ui.WatchFunc(func() struct{} {
		r.heads.Get()
		r.scroll.Y()
		r.scroll.MaxY()
		r.e.el.Size().Get()
		return struct{}{}
	}, func(_, _ struct{}) { r.follow() }, nil)
	ui.OnCleanup(func() { r.land() })
	r.e.vs.tell(&noteOutline{id: r.e.d.id, heads: r.heads.Get, at: r.at.Get, jump: r.jump})
}

func (r *noteReading) set(heads []noteHead) {
	if !slices.Equal(heads, r.heads.Peek()) {
		r.jumped = -1
		r.heads.Set(slices.Clone(heads))
	}
}

func (r *noteReading) follow() {
	heads := r.heads.Peek()
	y, end := ui.Untrack(r.scroll.Y), ui.Untrack(r.scroll.MaxY)
	if r.jumped >= 0 {
		if r.landed < 0 || abs32(y-r.landed) < 1 {
			r.at.Set(r.jumped)
			return
		}
		r.jumped = -1
	}
	at := 0
	for i, h := range heads {
		if noteTop+float32(r.e.st.LineTop(h.line)) <= y+headReach {
			at = i
		}
	}
	if end > 0 && y >= end-1 {
		at = max(len(heads)-1, 0)
	}
	r.at.Set(at)
}

// jump は i 番目の見出しを表示の上端に送る。離れた行の高さは描いてから決まるので、ほかの参加者の編集を入れたときと同じ仕組みで合わせ直す。
func (r *noteReading) jump(i int) {
	e, heads := r.e, r.heads.Peek()
	if i >= len(heads) || !e.el.Valid() {
		return
	}
	r.jumped, r.landed = i, -1
	r.at.Set(i)
	_, top := e.page.LocalToWindow(0, 0)
	e.keep, e.keepY, e.keepFor = heads[i].at, top+headRoom, 3
	e.settle()
	r.land()
	r.land = e.vs.ctx.After(100*time.Millisecond, func() { r.landed = ui.Untrack(r.scroll.Y) })
}

// readOutline は読むだけのノートの見出しを右の列に見せる。
func (a *App) readOutline(it *Item, body *ui.Signal[string], vs *viewerState, view *markdown.ViewElement) {
	heads := ui.NewMemoFunc(func() []noteHead {
		doc := parser.New(parser.Default | noteSyntax)
		doc.Set(body.Get())
		var out []noteHead
		for i := 1; i < doc.Len(); i++ {
			if b := doc.Block(i); b.Kind == parser.Heading {
				if name := parser.PlainText(doc.Inlines(i)); name != "" {
					out = append(out, noteHead{level: b.Level, at: b.Start, name: name})
				}
			}
		}
		return out
	}, slices.Equal)
	vs.tell(&noteOutline{id: it.ID, heads: heads.Get, at: func() int { return -1 }, jump: func(i int) {
		if h := heads.Peek(); i < len(h) {
			view.ScrollToAnchor(markdown.Slug(h[i].name))
		}
	}})
}

// headSection は出しているノートの見出し。クリックでその場所へ送り、読んでいる所の見出しに色を付ける。
func (a *App) headSection(it *Item, vs *viewerState) {
	ui.DynamicOn(func() *noteOutline {
		if o := vs.outline.Get(); o != nil && o.id == it.ID {
			return o
		}
		return nil
	}, func(o *noteOutline) {
		if o == nil {
			return
		}
		ui.Show(func() bool { return len(o.heads()) > 0 }, func() {
			kit.Section("見出し", nil, func() {
				ui.For(func() []int {
					out := make([]int, len(o.heads()))
					for i := range out {
						out[i] = i
					}
					return out
				}, func(i int) int { return i }, func(i int) {
					head := func() noteHead {
						if h := o.heads(); i < len(h) {
							return h[i]
						}
						return noteHead{}
					}
					name := func() string { return head().name }
					ui.Row().Style(sideRow, s.Margin(0, -8), s.Dynamic(func() s.Attr {
						least := 6
						for _, h := range o.heads() {
							least = min(least, h.level)
						}
						return s.Padding(0, 8, 0, float32(8+14*max(head().level-least, 0)))
					}), s.When(func() bool { return o.at() == i }, sideRowOn)).Label(name).KeepFocus().OnClick(func() { o.jump(i) }).Children(func() {
						ui.Text(name).Style(s.MinWidth(0), oneLine)
					})
				})
			})
		})
	})
}
