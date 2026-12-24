package kit

import (
	"runtime"
	"slices"

	"github.com/egoist/mygo/ui"
)

const maxVisits = 100

// Trail は開いたページの履歴。保存しない。
type Trail[P comparable] struct {
	pages []P
	at    int
	// changed は pages と at を変えるたびに増える
	changed *ui.Signal[int]
}

func NewTrail[P comparable]() *Trail[P] { return &Trail[P]{changed: ui.NewSignal(0)} }

// Visit は進む側を消して p を足す。
func (t *Trail[P]) Visit(p P) {
	if len(t.pages) > 0 && t.pages[t.at] == p {
		return
	}
	t.pages = append(t.pages[:min(t.at+1, len(t.pages))], p)
	if n := len(t.pages) - maxVisits; n > 0 {
		t.pages = slices.Delete(t.pages, 0, n)
	}
	t.at = len(t.pages) - 1
	t.changed.Set(t.changed.Peek() + 1)
}

// Replace は今の 1 か所を p に変える。
func (t *Trail[P]) Replace(p P) {
	if len(t.pages) == 0 {
		t.Visit(p)
		return
	}
	t.pages[t.at] = p
	t.changed.Set(t.changed.Peek() + 1)
}

// To は今のページ cur から d の向き（-1 が戻る、1 が進む）にある、alive なページのうち最も近いものの番号。なければ -1。
func (t *Trail[P]) To(cur P, d int, alive func(P) bool) int {
	t.changed.Get()
	for i := t.at + d; i >= 0 && i < len(t.pages); i += d {
		if p := t.pages[i]; p != cur && alive(p) {
			return i
		}
	}
	return -1
}

// Travel は To で得た番号のページに移り、そのページを返す。
func (t *Trail[P]) Travel(i int) P {
	t.at = i
	t.changed.Set(t.changed.Peek() + 1)
	return t.pages[i]
}

// TravelKeys は戻る・進むのショートカット。マウスの戻る・進むボタンは KeyBack と KeyForward で届く。
func TravelKeys(travel func(d int)) {
	back, forward := func() { travel(-1) }, func() { travel(1) }
	ui.Shortcut(0, ui.KeyBack, back)
	ui.Shortcut(0, ui.KeyForward, forward)
	if runtime.GOOS == "darwin" {
		ui.Shortcut(ui.Cmd, ui.KeyBracketLeft, back)
		ui.Shortcut(ui.Cmd, ui.KeyBracketRight, forward)
	} else {
		ui.Shortcut(ui.Alt, ui.KeyLeft, back)
		ui.Shortcut(ui.Alt, ui.KeyRight, forward)
	}
}

// TravelTips は戻る・進むのボタンの説明。
func TravelTips() (back, forward string) {
	if runtime.GOOS == "darwin" {
		return "戻る（Cmd [）", "進む（Cmd ]）"
	}
	return "戻る（Alt ←）", "進む（Alt →）"
}
