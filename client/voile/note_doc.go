package main

import (
	"errors"
	"slices"
	"time"

	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/editor"

	"github.com/4OF-fof/patchouli/sdk/go/core"
	"github.com/4OF-fof/patchouli/sdk/go/note"
)

// noteDoc は編集しているノート。コアは参加を接続ごとに数えるので、同じノートを一覧に重ねたビューアと別ウィンドウの両方で開いても、本文と参加は 1 つにする。
type noteDoc struct {
	a       *App
	lib, id string
	buf     *editor.Buffer
	text    *noteText
	note    *note.Note
	// views は出している画面の数
	views int
	// ready は一度でも参加できたか。それまでは入力を受けない
	ready   *ui.Signal[bool]
	state   *ui.Signal[noteState]
	peers   *ui.Signal[[]note.Peer]
	editors []*noteEditor
	// remote はほかの参加者の編集を入れた直後の本文の版。このときは画面をカーソルまで送らない
	remote uint64
	// typing は入力を変換している画面、pointer はカーソルのある画面
	typing, pointer *noteEditor
	// closing は最後の画面を閉じて、残りを送って抜けているところ。after は抜け終えるのを待っている、開き直したノート
	closing bool
	after   *noteDoc
	waiting bool
}

// noteState は参加の状態。problem は接続が切れたほかの理由で参加できないとき。
type noteState struct {
	phase   note.Phase
	problem string
}

// openNote はノートを開く。閉じるときは release を呼ぶ。
func (a *App) openNote(lib, id string) *noteDoc {
	var before *noteDoc
	for _, d := range a.notes {
		if d.lib != lib || d.id != id {
			continue
		}
		if !d.closing {
			d.views++
			return d
		}
		before = d
	}
	d := &noteDoc{
		a: a, lib: lib, id: id, views: 1,
		buf:   editor.NewBuffer(""),
		ready: ui.NewSignal(false),
		state: ui.NewSignal(noteState{}),
		peers: ui.NewSignalFunc[[]note.Peer](nil, slices.Equal),
	}
	d.text = newNoteText(d.buf, func(id string) bool { return d.item(id) == nil })
	d.note = note.New(d, lib, id)
	a.notes = append(a.notes, d)
	if before != nil {
		before.after, d.waiting = d, true
	} else {
		a.post(d.join)
	}
	return d
}

func (d *noteDoc) item(id string) *Item {
	if l := d.a.lib(d.lib); l != nil {
		return l.items[id]
	}
	return nil
}

// join は同時編集に参加する。コアにつながっていなければ、つながったときに rejoinNotes が参加させる。
func (d *noteDoc) join() {
	if d.waiting {
		return
	}
	if c := d.a.c(); c != nil && d.a.phase.Peek() == PhaseReady {
		d.note.Join(c)
	} else {
		d.note.Disconnect()
	}
}

func (a *App) rejoinNotes() {
	for _, d := range slices.Clone(a.notes) {
		d.join()
	}
}

func (a *App) dropNotes() {
	for _, d := range slices.Clone(a.notes) {
		d.note.Disconnect()
	}
}

func (d *noteDoc) release() {
	if d.views--; d.views > 0 {
		return
	}
	d.closing = true
	d.note.Leave(func() {
		d.a.notes = slices.DeleteFunc(d.a.notes, func(o *noteDoc) bool { return o == d })
		if d.note.Unsent() {
			d.a.ctx.Toast("ノートの保存に失敗しました")
		}
		if d.after != nil {
			d.after.waiting = false
			d.a.post(d.after.join)
		}
	})
}

// flushWait はアプリを終える前に、編集がコアに届くのを待つ上限。
const flushWait = 2 * time.Second

// flushNotes はアプリを終える前に、まだコアに届いていない編集を送る。
func (a *App) flushNotes() {
	notes := slices.Clone(a.notes)
	if len(notes) == 0 {
		return
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		for _, d := range notes {
			_ = d.note.Flush()
		}
	}()
	select {
	case <-done:
	case <-time.After(flushWait):
	}
}

// refused は編集に参加できず、読むことしかできないか。
func (d *noteDoc) refused() bool {
	st := d.state.Get()
	return !d.ready.Get() && st.phase == note.Lost && st.problem != ""
}

// 以下は note.Screen。

func (d *noteDoc) Post(f func()) { d.a.post(f) }

func (d *noteDoc) Text() string { return d.buf.String() }

func (d *noteDoc) Edit(edits []note.Edit) {
	out := make([]editor.Edit, len(edits))
	for i, e := range edits {
		out[i] = editor.Edit{Start: e.Start, End: e.End, Text: e.Text}
	}
	for _, e := range d.editors {
		e.hold(out)
	}
	d.buf.EditRemote(out...)
	d.remote = d.buf.Version()
}

func (d *noteDoc) Update() {
	st := noteState{phase: d.note.Phase()}
	if err := d.note.Err(); err != nil && !errors.Is(err, core.ErrLost) {
		st.problem = err.Error()
	}
	if st.phase == note.Joined {
		d.ready.Set(true)
	}
	d.state.Set(st)
	d.peers.Set(d.note.Peers())
}
