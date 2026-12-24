package kit

import (
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// ToastAction は知らせのボタン。
type ToastAction struct {
	Label string
	Run   func()
}

// ToastLook は知らせの見た目。
type ToastLook struct{ Box, Title, Button s.Attr }

// Toasts は操作を並べられる知らせ。myGo の知らせは操作を 1 つしか持てないため、ここに控えて View で並べる。
type Toasts struct{ actions map[string][]ToastAction }

func NewToasts() *Toasts { return &Toasts{actions: map[string][]ToastAction{}} }

// Add は操作を並べた知らせを出す。同じ id の知らせが出ていれば置き換える。wait が負なら閉じるまで出す。
func (t *Toasts) Add(c *ui.Context, id, title string, wait time.Duration, actions ...ToastAction) {
	t.actions[id] = actions
	c.AddToast(ui.Toast{ID: id, Title: title, Timeout: wait, OnClose: func() { delete(t.actions, id) }})
}

// CloseIf は in が true を返す ID の知らせを閉じる。
func (t *Toasts) CloseIf(c *ui.Context, in func(id string) bool) {
	var ids []string
	for id := range t.actions {
		if in(id) {
			ids = append(ids, id)
		}
	}
	for _, id := range ids {
		c.CloseToast(id)
	}
}

// View は知らせを出す層。下端の中央に積む。
func (t *Toasts) View(look ToastLook) {
	ui.ToastViewportBase(func(v ui.Element) {
		v.Style(s.AlignSelf(s.Center), s.Margin(s.AutoMargin, 16, 16), s.Gap(8), s.Align(s.Center))
	}, func(p ui.ToastParts) {
		p.Root.Style(RowC, look.Box)
		ui.Text(p.Title).Style(s.Grow(1), s.SingleLine(false), look.Title)
		button := func(label string, run func()) {
			p.CloseButton().Label(label).OnClick(func() {
				p.Dismiss()
				run()
			}).Style(look.Button).Children(func() { ui.Text(label) })
		}
		if p.Action != "" {
			button(p.Action, p.OnAction)
		}
		for _, x := range t.actions[p.ID] {
			button(x.Label, x.Run)
		}
	})
}
