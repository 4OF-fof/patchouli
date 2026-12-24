package main

import (
	"slices"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown"

	"github.com/4OF-fof/patchouli/sdk/md"
)

// noteOutline は出しているノートの見出し。at は読んでいる所の見出しの番号で、わからなければ -1。jump はその見出しまで送る。
type noteOutline struct {
	id    string
	heads func() []md.Head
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

// noteReading は編集できるノートの、読んでいる所。
type noteReading struct {
	e  *noteEditor
	at *ui.Signal[int]
	// seen は前に見た見出し。変わったら jumped を忘れる
	seen []md.Head
	// scroll は本文を送った位置
	scroll *ui.ScrollState
	// jumped は押して送った見出し。終わりの近くの見出しは上の端まで来ないので、landed の位置から動くまではこれを読んでいる所とする
	jumped int
	landed float32
	land   func()
}

func newNoteReading(e *noteEditor) *noteReading {
	return &noteReading{
		e: e, at: ui.NewSignal(0), scroll: ui.NewScrollState(),
		jumped: -1, land: func() {},
	}
}

func (r *noteReading) view() {
	ui.WatchFunc(func() struct{} {
		r.e.Heads()
		r.scroll.Y()
		r.scroll.MaxY()
		r.e.Area().Size().Get()
		return struct{}{}
	}, func(_, _ struct{}) { r.follow() }, nil)
	ui.OnCleanup(func() { r.land() })
	r.e.vs.tell(&noteOutline{id: r.e.d.id, heads: r.e.Heads, at: r.at.Get, jump: r.jump})
}

func (r *noteReading) follow() {
	heads := ui.Untrack(r.e.Heads)
	if !slices.Equal(heads, r.seen) {
		r.seen, r.jumped = heads, -1
	}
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
		if noteTop+float32(r.e.State().LineTop(h.Line)) <= y+headReach {
			at = i
		}
	}
	if end > 0 && y >= end-1 {
		at = max(len(heads)-1, 0)
	}
	r.at.Set(at)
}

// jump は i 番目の見出しを表示の上端に送る。
func (r *noteReading) jump(i int) {
	heads := ui.Untrack(r.e.Heads)
	if i >= len(heads) || !r.e.Area().Valid() {
		return
	}
	r.jumped, r.landed = i, -1
	r.at.Set(i)
	r.e.Bring(heads[i].At, headRoom)
	r.land()
	r.land = r.e.vs.ctx.After(100*time.Millisecond, func() { r.landed = ui.Untrack(r.scroll.Y) })
}

// readOutline は読むだけのノートの見出しを右の列に見せる。
func (a *App) readOutline(it *Item, body *ui.Signal[string], vs *viewerState, view *markdown.ViewElement) {
	heads := ui.NewMemoFunc(func() []md.Head { return md.Heads(body.Get()) }, slices.Equal)
	vs.tell(&noteOutline{id: it.ID, heads: heads.Get, at: func() int { return -1 }, jump: func(i int) {
		if h := heads.Peek(); i < len(h) {
			view.ScrollToAnchor(markdown.Slug(h[i].Name))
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
			a.section("見出し", func() {
				ui.For(func() []int {
					out := make([]int, len(o.heads()))
					for i := range out {
						out[i] = i
					}
					return out
				}, func(i int) int { return i }, func(i int) {
					head := func() md.Head {
						if h := o.heads(); i < len(h) {
							return h[i]
						}
						return md.Head{}
					}
					name := func() string { return head().Name }
					ui.Row().Style(sideRow, s.Margin(0, -8), s.Dynamic(func() s.Attr {
						least := 6
						for _, h := range o.heads() {
							least = min(least, h.Level)
						}
						return s.Padding(0, 8, 0, float32(8+14*max(head().Level-least, 0)))
					}), s.When(func() bool { return o.at() == i }, sideRowOn)).Label(name).KeepFocus().OnClick(func() { o.jump(i) }).Children(func() {
						ui.Text(name).Style(s.MinWidth(0), oneLine)
					})
				})
			})
		})
	})
}
