package main

import (
	"slices"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/4OF-fof/patchouli/sdk/go/core"
)

// hStageHead は項目の上に付ける行の高さ。アーカイブでは階層と件数、ページではアドレスを出す。
const hStageHead = 36

var (
	arcCrumb = s.Of(rowC, s.Height(24), s.Padding(0, 6), s.Radius(rSm), s.MinWidth(0), s.Shrink(1), s.FontSize(fsControl),
		s.TextColor(cMuted), pressFace, oneLine)
	arcHere   = s.Of(s.Padding(0, 6), s.MinWidth(0), s.Shrink(1), s.FontSize(fsControl), s.FontWeight(s.Medium), s.TextColor(cInk), oneLine)
	stageNote = s.Of(s.Padding(8, 14), s.Radius(8), s.MaxWidth(560), s.FontSize(fsControl), s.TextColor(cInk), s.Background(cOverlay),
		s.LineHeight(1.5), fadeSwap)
)

// archiveView はアーカイブの中身。格子の上に、開いたファイルを重ねる。
func (a *App) archiveView(it *Item, vs *viewerState) {
	ar := a.newArchive(it, vs)
	vs.arc = ar
	a.archives = append(a.archives, ar)
	ui.OnCleanup(func() {
		ar.close()
		a.archives = slices.DeleteFunc(a.archives, func(o *archive) bool { return o == ar })
		if vs.arc == ar {
			vs.arc = nil
		}
	})
	ui.Watch(vs.stage.Get, func(v, _ ui.Size) { ar.inner.stage.Set(ui.Size{Width: v.Width, Height: v.Height - hStageHead}) })
	ar.follow()
	ar.followThumbs()
	ui.DialogFor(ar.ask, ar.askDialog)
	ui.Column().Style(fill).Children(func() {
		ar.head()
		ui.Box().Style(s.Grow(1), s.MinHeight(0)).Children(func() {
			ui.DynamicOn(ar.place, func(p arcPlace) {
				ui.Column().Style(absFill, coverSwap(cStage)).Children(func() { ar.page(p) })
			})
			ui.Show(func() bool { return ar.at.Get().open != nil }, ar.layer)
			ui.Show(func() bool { return ar.note.Get() != "" }, func() {
				ui.Row().Style(s.Position(s.Absolute), s.Left(0), s.Right(0), s.Bottom(16), center).PassThrough(true).Children(func() {
					ui.Text(ar.note).Style(stageNote)
				})
			})
		})
	})
}

// arcPlace は格子の場所に出すもの。これが変わると入れ替える。
type arcPlace struct {
	box   *arcBox
	dir   *arcDir
	state arcState
}

func (ar *archive) place() arcPlace {
	at := ar.at.Get()
	return arcPlace{box: at.box, dir: at.dir, state: at.box.state.Get()}
}

func (ar *archive) page(p arcPlace) {
	say := func(icon *ui.SVG, head, body, action string, fn func()) {
		ui.Column().Style(fill, center).Children(func() { notice(icon, head, body, action, fn) })
	}
	switch {
	case p.state.phase == arcLocked:
		say(icLock, "このアーカイブはパスワードで保護されています", "", "パスワードを入力…", func() { ar.askBox(p.box) })
	case p.state.phase == arcFailed:
		say(icAlert, "アーカイブの読み込みに失敗しました", p.state.problem, "再読み込み", func() { ar.reload(p.box) })
	case p.dir == nil:
	case p.dir.count == 0:
		say(icArchive, "ファイルがありません", "", "", nil)
	default:
		ar.grid(p.dir)
	}
}

// head は見ている場所の階層と件数。いちばん外側では上の帯にアーカイブの名前があるので、件数だけを出す。
func (ar *archive) head() {
	ui.Row().Style(rowC, s.Height(hStageHead), s.NoShrink(true), s.Padding(0, ar.vs.pad.x), s.Gap(4)).Children(func() {
		headRow(ar.at.Get, func(at arcAt) {
			trail := at.trail()
			if len(trail) > 1 {
				ui.Box().Style(iconButton, s.Width(24), s.Height(24)).Label("上の階層へ戻る").Tooltip("上の階層へ戻る（Esc）").
					OnClick(func() { ar.back() }).Children(func() { ui.Icon(icChevL) })
				for i, t := range trail[:len(trail)-1] {
					if i > 0 {
						ui.Icon(icChevR).Style(s.FontSize(12), s.TextColor(cFaint), s.NoShrink(true))
					}
					ui.Box().Style(arcCrumb).Label(t.name).OnClick(func() {
						ar.from = trail[i+1].card
						ar.move(t.at)
					}).Children(func() { ui.Text(t.name).Style(oneLine) })
				}
				ui.Icon(icChevR).Style(s.FontSize(12), s.TextColor(cFaint), s.NoShrink(true))
				ui.Text(trail[len(trail)-1].name).Style(arcHere)
			}
			ui.Text(func() string {
				switch {
				case at.open != nil:
					list := ar.reach(at.dir)
					return numberText(slices.Index(list, at.open)+1) + " / " + numberText(len(list))
				case at.dir != nil && at.dir.count > 0:
					return numberText(at.dir.count) + " 件・" + sizeText(at.dir.size)
				}
				return ""
			}).Style(crumbText, s.NoShrink(true), s.Padding(0, 6))
		})
	})
}

// arcStep は階層の 1 段。card は上の階層の格子での、その段のカード。
type arcStep struct {
	name, card string
	at         arcAt
}

func (at arcAt) trail() []arcStep {
	var out []arcStep
	if at.open != nil {
		out = append(out, arcStep{name: titleOf(at.open.Data.Peek()), card: at.open.ID})
	}
	for d := at.dir; d != nil && d.parent != nil; d = d.parent {
		out = append(out, arcStep{name: d.name, card: d.cardID(), at: arcAt{box: at.box, dir: d}})
	}
	out = append(out, arcStep{name: at.box.name, card: at.box.id, at: arcAt{box: at.box, dir: at.box.root}})
	slices.Reverse(out)
	if at.box.up.box != nil {
		return append(at.box.up.trail(), out...)
	}
	return out
}

// arcCard はフォルダか中のアーカイブのカード。
type arcCard struct {
	id  string
	dir *arcDir
	it  *Item
}

// arcRow は格子の 1 行。cards があればカードの行、なければファイルの行。
type arcRow struct {
	jrow
	w     float32
	cards []arcCard
}

func (r arcRow) ids() []string {
	if r.cards == nil {
		return r.jrow.ids()
	}
	out := make([]string, len(r.cards))
	for i, c := range r.cards {
		out[i] = c.id
	}
	return out
}

func (d *arcDir) layout(width, target float32) flow[arcRow] {
	var cards []arcCard
	for _, sub := range d.dirs {
		cards = append(cards, arcCard{id: sub.cardID(), dir: sub})
	}
	for _, it := range d.nested {
		cards = append(cards, arcCard{id: it.ID, it: it})
	}
	files := justify(d.files, 0, width, target).rows
	out := flow[arcRow]{rows: []arcRow{{jrow: files[0]}}, at: map[string]int{}}
	n := max(1, int((width+cardGapX)/(cardMin+cardGapX)))
	w := (width - float32(n-1)*cardGapX) / float32(n)
	for i := 0; i < len(cards); i += n {
		part := cards[i:min(i+n, len(cards))]
		out.rows = append(out.rows, arcRow{jrow: jrow{key: "card:" + part[0].id}, w: w, cards: part})
	}
	for _, r := range files[1:] {
		out.rows = append(out.rows, arcRow{jrow: r})
	}
	for i, r := range out.rows {
		for _, id := range r.ids() {
			out.at[id] = i
		}
	}
	return out
}

type arcKey struct {
	box *arcBox
	id  string
}

func (ar *archive) grid(d *arcDir) {
	lay := ui.NewMemoFunc(func() flow[arcRow] {
		ar.shapes.Get()
		return d.layout(ar.vs.stage.Get().Width-2*ar.vs.pad.x-wScrollbar, float32(ar.a.rowHeight.Get()))
	}, nil)
	box, lift := ar.at.Peek().box, ar.a.lifter()
	clear(ar.cells)
	list := ui.List(func() []arcRow { return lay.Get().rows }, func(r arcRow) string { return r.key }, func(r arcRow, _ ui.ListRow) {
		if r.pad > 0 {
			ui.Box().Style(s.Height(r.pad))
			return
		}
		gap := float32(0)
		for _, c := range r.cards {
			ar.cells[c.id] = ar.card(c).Style(s.Margin(0, 0, cardGapY-gapGrid, gap), s.Width(r.w), moveFrom(arcKey{box, c.id}))
			gap = cardGapX
		}
		end := float32(0)
		for _, p := range r.cells {
			ar.cell(p, p.x-end, r.h, lift)
			end = p.x + p.w
		}
	}).Style(s.Grow(1), s.Gap(gapGrid)).RowStyle(s.Of(flowLine, s.Padding(0, ar.vs.pad.x))).EstimatedRowHeight(rowTarget)
	flowRows(list, lay, func(id string) ui.Element { return ar.cells[id] })
	ar.scrollTo = func(id string) {
		if i, ok := lay.Peek().at[id]; ok {
			list.ScrollTo(i, 0, springGlide)
		}
	}
	if i, ok := ui.Untrack(lay.Get).at[ar.from]; ok {
		list.ScrollTo(i, s.Center)
	}
	ar.from = ""
}

func (ar *archive) card(c arcCard) ui.Element {
	name, note := "", ""
	open := func() {}
	if c.it != nil {
		name, note = titleOf(c.it.Data.Peek()), sizeText(c.it.Entry.size)
		open = func() { ar.open(c.it) }
	} else {
		name, note = c.dir.name, numberText(c.dir.count)
		at := arcAt{box: ar.at.Peek().box, dir: c.dir}
		open = func() { ar.move(at) }
	}
	return ui.Column().Style(cardBox).Group().Label(name).OnClick(open).Children(func() {
		if c.it != nil {
			ui.Box().Style(cardFrame, center, s.Background(cCard)).Children(func() {
				ui.Icon(icArchive).Style(s.FontSize(32), s.TextColor(cMuted))
				ar.lockMark(c.it, func() {})
			})
		} else {
			ar.a.cover(c.dir.faces, nil)
		}
		ui.Row().Style(rowC, s.Gap(6), s.MinWidth(0)).Children(func() {
			ui.Text(name).Style(cardName)
			ui.Spacer()
			ui.Text(note).Style(cardNote)
		})
	})
}

// cell はファイルのカード。前から出ていたものは前の位置から動き、開いたファイルとのあいだを飛ぶ。
func (ar *archive) cell(p placed, gap, h float32, lifts func(*ui.Signal[bool])) {
	it := p.it
	lift := ui.NewSignal(ar.returning == it.ID)
	lifts(lift)
	enter := s.Enter(s.Opacity(0))
	if ar.cells[it.ID].Valid() {
		enter = s.Of()
	}
	el := ui.Box().Group().Style(cellBox, enter, s.Margin(0, 0, 0, gap), s.Width(p.w), s.Height(h)).
		Label(titleOf(it.Data.Peek())).OnClick(func() { ar.open(it) })
	ar.cells[it.ID] = el
	el.Children(func() {
		ui.Show(func() bool { return ar.at.Get().open != it }, func() {
			free := func() bool { return ar.at.Get().open == nil }
			ui.Box().Style(mediaClip, ar.a.cardFly(it.ID, free, lift), s.Enter(s.Opacity(0)), s.Exit(s.Opacity(0))).Children(func() {
				ar.a.thumbView(it, max(p.w, h), nil)
				ar.lockMark(it, func() { ar.a.cellBadge(it) })
				ui.Column().Style(caption).Children(func() { ui.Text(titleOf(it.Data.Peek())).Style(captionText) })
			})
		})
	})
}

// lockMark はパスワードが要るファイルに錠の印を付け、ほかには none を出す。
func (ar *archive) lockMark(it *Item, none func()) {
	ui.Show(func() bool { return ar.locked(it) }, func() {
		ui.Row().Style(badge).Children(func() { ui.Icon(icLock).Style(s.FontSize(11)) })
	}, none)
}

// layer は開いたファイルを格子に重ねる。地は別の層にして、閉じるときに項目が一緒に透けないようにする。
func (ar *archive) layer() {
	ui.Box().Style(absFill, s.Background(cStage), fadeSwap)
	ui.Box().Style(absFill).ChildExit(s.Dynamic(func() s.Attr {
		return s.Of(s.Opacity(0), s.X(float32(-60*ar.inner.dir.Get())))
	})).Children(func() {
		ui.DynamicOn(func() *Item { return ar.at.Get().open }, func(it *Item) {
			if it != nil {
				ar.a.media(it, ar.inner)
			}
		})
	})
}

// fileView は表示できない形式のファイル。実行できるものは、既定のアプリで開くとそのまま動くので開かせない。
func (ar *archive) fileView(it *Item, card func()) {
	l := ar.a.lib(ar.lib)
	ui.Column().Style(s.Align(s.Center), s.Gap(16)).Children(func() {
		card()
		if it.Entry.executable || l == nil || l.Info.Peek().Secret {
			return
		}
		ui.Button("既定のアプリで開く").OnClick(func() {
			ar.take(it, it.Entry.box.password.Peek(), func(out core.Extracted, err error) {
				if err != nil {
					ar.refused(it, err)
					return
				}
				openDefault(out.FilePath)
			})
		})
	})
}

func (ar *archive) askDialog(q *arcAsk, panel ui.Element) {
	panel.Label("パスワードを入力").Style(dlgPanel, s.Width(400))
	text, wrong, busy := ui.NewSignal(""), ui.NewSignal(false), ui.NewSignal(false)
	ui.OnCleanup(func() {
		if busy.Peek() {
			ar.drop()
		}
	})
	ui.Text("パスワードを入力").Style(dlgTitle)
	ui.Text("「"+q.name+"」を開くにはパスワードが必要です。").Style(s.FontSize(fsControl), s.TextColor(cMuted), s.LineHeight(1.6))
	in := ui.TextInput(text).Password(true)
	run := func() {
		if busy.Peek() || text.Peek() == "" {
			return
		}
		busy.Set(true)
		wrong.Set(false)
		q.try(text.Peek(), func(err error) {
			busy.Set(false)
			if _, need := core.PasswordOf(err); need {
				wrong.Set(true)
				in.SetTextSelection(0, len([]rune(text.Peek())))
				in.Focus()
				return
			}
			ar.ask.Set(nil)
			if err == nil {
				q.then()
			} else {
				ar.vs.ctx.Toast("アーカイブの読み込みに失敗しました：" + err.Error())
			}
		})
	}
	in.OnSubmit(run).Label("パスワード").Style(s.Height(hControl), s.FontSize(fsControl))
	in.Focus()
	ui.Show(wrong, func() {
		ui.Text("パスワードが正しくありません").Style(s.FontSize(fsMeta), s.TextColor(cDanger), foldIn)
	})
	ui.Row().Style(dlgFoot).Children(func() {
		ui.Button("キャンセル").OnClick(func() { ar.ask.Set(nil) })
		ui.PrimaryButton("開く").Disabled(func() bool { return text.Get() == "" || busy.Get() }).OnClick(run)
	})
}
