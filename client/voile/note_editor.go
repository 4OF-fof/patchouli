package main

import (
	"slices"
	"strings"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/editor"

	"github.com/4OF-fof/patchouli/sdk/go/note"
	"github.com/4OF-fof/patchouli/sdk/md"
)

// noteLook はノートの見た目。
var noteLook = &md.Look{
	Paper: cPaper, Side: cSide, Card: cCard, Ink: cInk, Ink2: cInk2, Ink3: cInk3, Muted: cMuted, Line: cLineStrong,
	Accent: cAccent, AccentSoft: cAccentSoft, Hover: cHover, Danger: cDanger,
	Light: figureColors(lightPal), Dark: figureColors(darkPal),
	Text:     editor.Font{Family: "system-ui", Size: 15},
	Mono:     editor.Font{Family: "monospace", Size: 13},
	Headings: [6]editor.Font{{Size: 26, Weight: 700}, {Size: 21, Weight: 700}, {Size: 18, Weight: 600}, {Size: 16, Weight: 600}, {Size: 15, Weight: 600}, {Size: 14, Weight: 600}},
	Leading:  1.85, Small: fsMeta, Tiny: fsTiny, RadiusSm: rSm, RadiusMd: rMd,
	Check: checkBox, CheckOn: checkBoxOn, Row: pickRow, RowOn: sideRowOn, Button: iconButton, ButtonOn: iconButtonOn,
	Menu: s.Of(floatPanel, s.Width(300), s.Padding(5), popupIn(ui.SideBottom)),
	Bar:  s.Of(floatPanel, rowC, s.Gap(2), s.Padding(4), popupIn(ui.SideTop)),
}

func figureColors(p palette) md.FigureColors {
	return md.FigureColors{Paper: p.paper, Ink: p.ink, Muted: p.muted, Line: p.ink.MixOklab(p.muted, 0.28), Side: p.side, Card: p.card, Border: p.line.MixOklab(p.ink, 0.12), Accent: p.accent}
}

// noteEditor はノートの本文を書き直す画面。同時編集と、素材のリンクと埋め込みと取り込みを、共通のエディタに足す。
type noteEditor struct {
	*md.Editor
	a       *App
	d       *noteDoc
	vs      *viewerState
	reading *noteReading
	host    *noteHost
	// page は本文を送る部品
	page ui.Element
	// dropAt はファイルをドロップする位置。なければ -1
	dropAt int
}

func (a *App) newNoteEditor(d *noteDoc, vs *viewerState) *noteEditor {
	e := &noteEditor{a: a, d: d, vs: vs, dropAt: -1}
	e.host = a.newNoteHost(d.lib, vs, d.item, e.open)
	e.Editor = a.md.Editor(md.Options{
		Text: d.text, Label: "ノートの本文", ReadOnly: func() bool { return !d.ready.Get() },
		Open:   func(dest string, anchor func(string)) { a.openNoteLink(dest, vs, anchor) },
		Name:   func(dest string) string { return a.noteLinkName(dest, d.item) },
		Broken: e.brokenLinks, Links: e.findLinks, Embed: func(pics []md.Pic, wide bool, place func()) { e.host.embeds(pics, wide, place) },
		Table: a.noteOptions, Paste: e.pasteFiles, Changed: e.changed, Over: e.paintOver,
		Leave: func() {
			if vs.home.Valid() {
				vs.home.Focus()
			}
		},
	})
	e.reading = newNoteReading(e)
	return e
}

func (e *noteEditor) open(dest string) { e.Open(dest) }

// view は本文を置く。高さは本文に合わせるので、送るのは外側。
func (e *noteEditor) view() {
	e.View()
	ui.WatchFunc(e.d.peers.Get, func(peers, _ []note.Peer) { e.showPeers(peers) }, nil)
	e.reading.view()
	ui.OnCleanup(func() {
		if e.d.typing == e {
			e.d.typing = nil
			e.d.note.Hold(false)
		}
		e.unpoint()
		if e.vs.note == e {
			e.vs.note = nil
		}
	})
	e.vs.note = e
}

// brokenLinks は項目がないリンクの行き先。
func (e *noteEditor) brokenLinks() []string {
	if l := e.a.lib(e.d.lib); l != nil {
		l.Loaded.Get()
		l.Changed.Get()
	}
	var out []string
	for _, dest := range e.d.text.Links() {
		if e.d.broken(dest) && !slices.Contains(out, dest) {
			out = append(out, dest)
		}
	}
	return out
}

// changed は本文・選択・変換・フォーカスのどれかが変わったとき。
func (e *noteEditor) changed() {
	d, st := e.d, e.State()
	switch {
	case st.Composing():
		d.typing = e
		d.note.Hold(true)
	case d.typing == e:
		d.typing = nil
		d.note.Hold(false)
	}
	d.note.Changed()
	if e.Area().FocusWithin() {
		d.pointer = e
		sel := st.Selection()
		d.note.SetCursor(sel.Anchor, sel.Head)
	} else {
		e.unpoint()
	}
	if len(d.peers.Peek()) > 0 {
		d.peers.Set(d.note.Peers())
	}
}

func (e *noteEditor) unpoint() {
	if e.d.pointer == e {
		e.d.pointer = nil
		e.d.note.SetCursor(-1, -1)
	}
}

const noteChoices = 8

// findLinks は [[ の候補の項目を探す。何も打っていなければ新しい順に出す。
func (e *noteEditor) findLinks(query string, embed bool, show func([]md.Choice)) (cancel func()) {
	a, d := e.a, e.d
	if strings.TrimSpace(query) == "" {
		show(e.links(e.recent(embed), embed))
		return nil
	}
	return e.vs.ctx.After(80*time.Millisecond, func() {
		go func() {
			var hits []struct {
				ID string `json:"id"`
			}
			err := a.call("items.search", a.withToday(map[string]any{"library": d.lib, "query": query, "chips": []map[string]any{}}), &hits)
			a.post(func() {
				if err != nil {
					return
				}
				var items []*Item
				for _, h := range hits {
					if it := d.item(h.ID); it != nil && e.fits(it, embed) && len(items) < noteChoices {
						items = append(items, it)
					}
				}
				show(e.links(items, embed))
			})
		}()
	})
}

// fits は候補にしてよい項目か。ノート自身は出さず、ノートは埋め込めない。
func (e *noteEditor) fits(it *Item, embed bool) bool {
	return it.ID != e.d.id && !(embed && it.Data.Peek().Note)
}

// recent は新しい順の候補。ノートと同じフォルダの項目を先に出す。
func (e *noteEditor) recent(embed bool) []*Item {
	d := e.d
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
		if e.fits(it, embed) {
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
	return items[:min(len(items), noteChoices)]
}

func (e *noteEditor) links(items []*Item, embed bool) []md.Choice {
	out := make([]md.Choice, len(items))
	for i, it := range items {
		d := it.Data.Peek()
		out[i] = md.Choice{Key: it.ID, Label: titleOf(d), Side: e.a.folderPath(it.Lib, d.Folder), Icon: kindIcon(kindOf(d)), Run: func() {
			e.State().Insert(noteRef(it.Data.Peek(), embed))
		}}
	}
	return out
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
	e.State().TextBackgrounds = marks
	e.State().Refresh()
	e.RepaintOver()
}

// paintOver はほかの参加者のカーソルと名前、ファイルをドロップする位置。
func (e *noteEditor) paintOver(p *ui.Painter, r ui.Rect) {
	for _, o := range e.d.peers.Peek() {
		if o.Head < 0 {
			continue
		}
		at, ok := e.State().Rect(o.Head)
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
		if at, ok := e.State().Rect(e.dropAt); ok {
			p.Fill(ui.Rect{X: r.X + at.X - 1, Y: r.Y + at.Y, W: 2, H: at.H}, cAccent, 1)
		}
	}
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

// noteEdit は編集できるノート。開いたときはビューアがキーを受け、本文をクリックすると書き始める。
func (a *App) noteEdit(d *noteDoc, vs *viewerState) {
	e := a.newNoteEditor(d, vs)
	e.page = ui.ScrollView().Style(s.Grow(1), s.MinHeight(0)).TrackScroll(e.reading.scroll)
	e.page.Children(func() {
		sheet := ui.Column().Style(s.Padding(noteTop, 0, 0), s.Dynamic(func() s.Attr { return s.MinHeight(e.page.Size().Get().Height) })).Children(func() {
			ui.Column().Style(noteColumn).Children(e.view)
			ui.Box().Style(s.Grow(1), s.MinHeight(72), s.NoShrink(true), s.Cursor(s.CursorText)).OnPress(func(down bool) {
				if down {
					e.End()
				}
			})
		})
		e.Scrolls(e.page, sheet)
	})
	e.acceptFiles(e.page)
	e.host.sounds()
	a.noteStatus(d)
	if a.writing == d.id {
		a.writing = ""
		ui.Watch(d.ready.Get, func(ready, _ bool) {
			if ready {
				vs.ctx.After(32*time.Millisecond, e.Focus)
			}
		})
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
