package kit

import (
	"strings"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

const (
	padFinder  = 12
	maxFinder  = 30
	tallFinder = 380
)

// Hit は検索のダイアログに並べる 1 件。Where は右端に薄く出す場所で、Name だけを探す。
type Hit struct {
	Name, Where string
	Icon        *ui.SVG
	Open        func()
}

// Finder は名前で探して開くダイアログ。hits は開いたときと、読んだ値が変わったときに、候補を並べる順に返す。
func Finder(open *ui.Signal[bool], hint string, hits func() []Hit) {
	ui.Dialog(open, func(panel ui.Element) {
		panel.Label("検索").Style(DialogPanel, s.Width(520), s.Padding(padFinder), s.Gap(8))
		q, sel := ui.NewSignal(""), ui.NewSignal(0)
		found := ui.NewMemoFunc(func() []Hit {
			needle := strings.ToLower(strings.TrimSpace(q.Get()))
			var out []Hit
			for _, h := range hits() {
				if len(out) < maxFinder && (needle == "" || strings.Contains(strings.ToLower(h.Name), needle)) {
					out = append(out, h)
				}
			}
			return out
		}, nil)
		ui.Watch(q.Get, func(_, _ string) { sel.Set(0) })
		choose := func(h Hit) {
			open.Set(false)
			h.Open()
		}
		in := ui.SearchField(q).Placeholder(hint)
		in.Label("検索").Style(InputBox, s.Width(s.Fill))
		in.OnSubmit(func() {
			if list := found.Peek(); len(list) > 0 {
				choose(list[min(sel.Peek(), len(list)-1)])
			}
		})
		in.OnKey(func(e ui.KeyEvent) bool {
			step := map[ui.Key]int{ui.KeyDown: 1, ui.KeyUp: -1}[e.Key]
			if n := len(found.Peek()); step != 0 && n > 0 {
				sel.Set((sel.Peek() + n + step) % n)
			}
			return step != 0
		})
		ui.Current().After(30*time.Millisecond, func() { in.Focus() })
		PickList(padFinder, tallFinder, nil, func() {
			ui.Show(func() bool { return len(found.Get()) == 0 }, func() {
				ui.Text("一致する項目がありません").Style(s.FontSize(FsMeta), s.TextColor(Muted), s.Padding(10, 8))
			})
			ui.Dynamic(func() {
				for i, h := range found.Get() {
					ui.Row().Style(SideRow, s.Margin(0), s.When(func() bool { return sel.Get() == i }, SideRowOn)).Label(h.Name).
						OnHover(func(in bool) {
							if in {
								sel.Set(i)
							}
						}).OnClick(func() { choose(h) }).Children(func() {
						ui.Icon(h.Icon).Style(SideIcon)
						ui.Text(h.Name).Style(s.Grow(1), s.MinWidth(0), OneLine)
						ui.Text(h.Where).Style(SideMeta)
					})
				}
			})
		})
	})
}
