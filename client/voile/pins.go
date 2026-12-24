package main

import (
	"slices"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/4OF-fof/patchouli/sdk/kit"
)

// Pin はサイドバーにピン留めしたフォルダかタグ。Kind は PlaceFolder か PlaceTag。
type Pin struct {
	Kind PlaceKind `json:"kind"`
	ID   string    `json:"id"`
}

func (a *App) setPins(p []Pin) { a.setPinsOf(a.where.Peek().Lib, p) }

func (a *App) setPinsOf(lib string, p []Pin) {
	if lib == "" {
		return
	}
	if a.state.Pins == nil {
		a.state.Pins = map[string][]Pin{}
	}
	if len(p) == 0 {
		delete(a.state.Pins, lib)
	} else {
		a.state.Pins[lib] = p
	}
	if a.where.Peek().Lib == lib {
		a.pins.Set(p)
	}
	a.persist()
}

func (a *App) togglePin(p Pin) {
	cur := slices.Clone(a.pins.Peek())
	if i := slices.Index(cur, p); i >= 0 {
		a.setPins(slices.Delete(cur, i, i+1))
		return
	}
	a.setPins(append(cur, p))
}

func (a *App) pinMenuItem(m *ui.Menu, p Pin) {
	label := "サイドバーにピン留め"
	if slices.Contains(a.pins.Peek(), p) {
		label = "ピン留めを外す"
	}
	m.Item(label).OnClick(func() { a.togglePin(p) })
}

// tagCounts はタグごとの、そのタグかサブタグが付いた項目の数。項目が変わると Changed が進む。書き換えない。
func (l *Lib) tagCounts() map[string]int {
	l.Changed.Get()
	return l.tagN
}

type pinRow struct {
	Pin
	Name  string
	Count int
}

// pinRows はサイドバーに出すピン留め。なくなったフォルダと、どの項目にも付いていないタグは出さない。
func (a *App) pinRows(l *Lib) []pinRow {
	pins := a.pins.Get()
	if len(pins) == 0 {
		return nil
	}
	folders := byFolderID(l.Folders.Get())
	counts := l.tagCounts()
	var out []pinRow
	for _, p := range pins {
		switch p.Kind {
		case PlaceFolder:
			if f, ok := folders[p.ID]; ok {
				out = append(out, pinRow{Pin: p, Name: f.Name, Count: f.Count})
			}
		case PlaceTag:
			if n := counts[p.ID]; n > 0 {
				out = append(out, pinRow{Pin: p, Name: p.ID, Count: n})
			}
		}
	}
	return out
}

// movePins は出ている行の並べ替えを、出ていないピン留めを後ろに残したまま当てる。
func (a *App) movePins(shown []pinRow, rows []int, to int) {
	vis := make([]Pin, len(shown))
	on := map[Pin]bool{}
	for i, r := range shown {
		vis[i] = r.Pin
		on[r.Pin] = true
	}
	out := ui.MoveItems(vis, rows, to)
	for _, p := range a.pins.Peek() {
		if !on[p] {
			out = append(out, p)
		}
	}
	a.setPins(out)
}

func (a *App) pinSection(l *Lib) {
	shown := kit.Fold(sideFold(l.ID, "ピン留め"))
	rows := ui.NewMemoFunc(func() []pinRow { return a.pinRows(l) }, slices.Equal)
	ui.Show(func() bool { return len(rows.Get()) > 0 }, func() {
		ui.Column().Style(foldIn).Children(func() {
			a.sectionHead("ピン留め", shown)
			ui.Show(shown, func() {
				ui.Column().Style(foldIn).Children(func() {
					ui.List(rows.Get, func(r pinRow) Pin { return r.Pin }, func(r pinRow, _ ui.ListRow) { a.pinRowView(l, r) }).
						Reorder(func(idx []int, to int) { a.movePins(rows.Peek(), idx, to) }).
						MoveAnimation(moveLift)
				})
			})
		})
	})
}

func (a *App) pinRowView(l *Lib, r pinRow) {
	w := Where{Lib: l.ID, Kind: r.Kind, ID: r.ID}
	on := func() bool { return a.where.Get() == w }
	over := ui.NewSignal(false)
	row := ui.Row().Style(sideRow, popIn, s.When(on, sideRowOn), s.When(over, dropRow)).Label(r.Name).
		OnClick(func() { a.choose(w) }).
		ContextMenu(a.placeMenu(w))
	icon := icTag
	if r.Kind == PlaceFolder {
		icon = icFolder
		a.folderDrop(row, l.ID, r.ID, over)
	}
	row.Children(func() {
		ui.Icon(icon).Style(sideIcon, faceMotion, s.When(on, s.TextColor(cAccentInk)))
		ui.Text(r.Name).Style(s.Grow(1), oneLine)
		ui.Text(countText(r.Count)).Style(sideCount)
	})
}

// pinButton は題名の横のピン。見ているフォルダかタグをピン留めする。
func (a *App) pinButton(p Pin) {
	pinned := func() bool { return slices.Contains(a.pins.Get(), p) }
	ui.Box().Style(pinBox, s.When(pinned, s.TextColor(cAccentInk), s.Hover(s.TextColor(cAccentInk)))).
		Tooltip(func() string {
			if pinned() {
				return "ピン留めを外す"
			}
			return "サイドバーにピン留め"
		}).
		OnClick(func() { a.togglePin(p) }).
		Children(func() {
			ui.Icon(func() *ui.SVG {
				if pinned() {
					return icPinOn
				}
				return icPin
			}).Style(s.FontSize(14)).ContentTransition(swapText)
		})
}

var pinBox = s.Of(s.Width(26), s.Height(26), s.Radius(rMd), center, s.NoShrink(true), s.TextColor(cMuted),
	pressFace, s.Pressed(s.Scale(0.94)), popIn)
