package main

import (
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

var (
	toastBox = s.Of(rowC, s.Gap(12), s.Padding(8, 14), s.Radius(8), s.MaxWidth(480), s.FontSize(fsBody),
		s.Background(s.Palette.Inverse), s.TextColor(s.Palette.InverseText), s.Shadow(s.BoxShadow{Y: 4, Blur: 16, Color: s.RGBA(0, 0, 0, 0.2)}), popIn)
	toastButton = s.Of(center, s.Height(hControl), s.Padding(0, 12), s.Radius(rMd), s.NoShrink(true), s.FontSize(fsControl), s.Cursor(s.CursorPointer),
		s.Background(s.RGBA(255, 255, 255, 0.15)), s.BorderWidth(1), s.BorderColor(s.RGBA(255, 255, 255, 0.3)),
		s.Hover(s.Background(s.RGBA(255, 255, 255, 0.25))), s.Pressed(s.Background(s.RGBA(255, 255, 255, 0.3))), faceMotion)
)

// toasts は通知の置き場所と見た目。上の帯の下の右端に、新しいものを上に積む。
func toasts() {
	ui.ToastViewportBase(func(v ui.Element) {
		v.Style(s.Position(s.Absolute), s.Top(hToolbar+12), s.Right(16), s.Align(s.End), s.Reverse(true), s.Gap(8))
	}, func(t ui.ToastParts) {
		t.Root.Style(toastBox)
		ui.Text(t.Title).Style(s.Grow(1), s.FontWeight(s.Medium))
		if t.Action != "" {
			t.ActionButton().Style(toastButton).Children(func() { ui.Text(t.Action) })
		}
	})
}

// dropMenu は el を押すと開くメニューを付ける。メニューはウィンドウの中に描き、side の側に出して el に重ねない。
func dropMenu(el ui.Element, side ui.Side, align s.Alignment, build func(m *ui.Menu)) *ui.Signal[bool] {
	open := ui.NewSignal(false)
	el.PopoverMenuButton(build, ui.PopoverMenuButtonOptions{
		Placement: ui.Placement{Side: side, Align: align, Offset: 6},
		Open:      open,
		Panel:     s.Of(s.MinWidth(180), s.FontSize(fsControl), popupIn(side)),
		Item:      s.Of(s.MinHeight(hSideRow)),
	})
	return open
}

// confirmDialog は取り消せない操作の前に確かめる。はじめのフォーカスはキャンセルに置く。
func (a *App) confirmDialog() {
	d := a.dlg
	close := func() { d.alertOpen.Set(false) }
	ui.Watch(d.alertOpen.Get, func(open, _ bool) {
		if fn := d.alertCancel; !open && fn != nil {
			d.alertCancel = nil
			fn()
		}
	})
	ui.Dialog(d.alertOpen, func(panel ui.Element) {
		title, text := d.alertTitle.Peek(), d.alertText.Peek()
		panel.Role(ui.RoleAlertDialog).Label(title).Style(dlgPanel, s.Width(420))
		ui.Text(title).Style(dlgTitle, s.LineHeight(1.5))
		panel.DescribedBy(ui.Text(text).Style(s.FontSize(fsControl), s.TextColor(cMuted), s.LineHeight(1.6)))
		ui.Row().Style(dlgFoot).Children(func() {
			ui.PrimaryButton("キャンセル").OnClick(close).Focus()
			ui.Button(d.alertOK.Peek()).Style(s.TextColor(cDanger)).OnClick(func() {
				d.alertCancel = nil
				close()
				if d.alertRun != nil {
					d.alertRun()
				}
			})
		})
	})
}
