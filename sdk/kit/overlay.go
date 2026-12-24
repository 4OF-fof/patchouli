package kit

import (
	"strings"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

var (
	shadeColor = s.LightDark(s.RGBA(0, 0, 0, 0.2), s.RGBA(0, 0, 0, 0.5))
	deepColor  = s.LightDark(s.RGBA(0, 0, 0, 0.26), s.RGBA(0, 0, 0, 0.6))

	ShadowPopover = s.BoxShadow{Y: 12, Blur: 32, Color: shadeColor}
	ShadowDialog  = s.BoxShadow{Y: 24, Blur: 60, Color: deepColor}

	PopoverPanel = s.Of(s.Background(Card), s.BorderWidth(1), s.BorderColor(LineStrong), s.Radius(RLg), s.Shadow(ShadowPopover), s.Overflow(s.Scroll),
		ui.Animate(&ui.Transition{Animation: SpringLift, Opacity: true, Pose: true}),
		s.Enter(s.Opacity(0), s.Y(-4), s.Scale(0.98)), s.Exit(s.Opacity(0), s.Y(-4), s.Scale(0.98)))
	DialogPanel = s.Of(s.Background(Paper), s.BorderWidth(1), s.BorderColor(LineStrong), s.Radius(RDialog), s.Shadow(ShadowDialog),
		s.MaxWidth(760), s.Padding(PadDialog), s.Gap(16),
		ui.Animate(&ui.Transition{Animation: SpringOpen, Opacity: true, Pose: true}),
		s.Enter(s.Opacity(0), s.Y(10), s.Scale(0.98)), s.Exit(s.Opacity(0), s.Y(6)))
	DialogTitle = s.Of(s.FontSize(FsTitle), s.FontWeight(s.Bold), s.LineHeight(1.4))
	DialogFoot  = s.Of(RowC, s.Gap(8), s.Justify(s.End))

	// MenuStart と MenuEnd は、クリックで開くメニューの出し方。ボタンの下に、左端か右端をそろえて出す
	MenuPanel = s.Of(s.MinWidth(120), s.FontSize(FsControl))
	MenuStart = ui.PopoverMenuButtonOptions{Placement: ui.Placement{Side: ui.SideBottom, Align: s.Start, Offset: 6}, Panel: MenuPanel, Item: s.Of(s.MinHeight(HControl))}
	MenuEnd   = ui.PopoverMenuButtonOptions{Placement: ui.Placement{Side: ui.SideBottom, Align: s.End, Offset: 6}, Panel: MenuPanel, Item: s.Of(s.MinHeight(HControl))}
)

// Popover は open の間、anchor の隣に面を出す。どのポップオーバーもこれで出す。
// myGo の面は anchor に付いて動き、スクロールで隠れた anchor に付けると画面の外に出るため、開くときに anchor を見える所まで送り、anchor が隠れたら閉じる。
func Popover(anchor ui.Element, open *ui.Signal[bool], body func(panel ui.Element), at ui.Placement) {
	ui.Popover(anchor, open, func(panel ui.Element) {
		anchor.ScrollIntoView(ui.ScrollIntoViewOptions{})
		ui.Watch(anchor.InView(ui.InViewOptions{}).Get, func(in, was bool) {
			if was && !in {
				open.Set(false)
			}
		})
		panel.Style(PopoverPanel)
		body(panel)
	}, at)
}

// PickList はポップオーバーやダイアログの中の、検索や開閉で行が増減する一覧。高さは limit まで。
// myGo はパネルの高さが変わるたびに位置を決め直すため、行が減っても一覧を縮めず、開いてから最も高かったときの高さに保つ。
// all は開閉で増える行も含めた高さ。渡すと初めからその高さにする。pad はパネルの左右の余白。
func PickList(pad, limit float32, all func() float32, body func()) {
	list := ui.ScrollView().Style(Bleed(pad), s.MaxHeight(limit))
	size := list.Size()
	tall := float32(0)
	list.Children(func() {
		ui.Column().Style(s.Padding(0, pad), s.Dynamic(func() s.Attr {
			tall = max(tall, size.Get().Height)
			if all != nil {
				tall = max(tall, min(all(), limit))
			}
			return s.MinHeight(tall)
		})).Children(body)
	})
}

// ListNote は一覧に並べるものがないときや、一覧に添える文。
func ListNote(text func() string) {
	ui.Text(text).Style(s.FontSize(FsMeta), s.TextColor(Muted), s.Padding(6, 8), s.LineHeight(1.6), s.SingleLine(false))
}

// Asker は名前の入力と、取り消せない操作の前の確認のダイアログ。ウィンドウに 1 つ持ち、View を画面に置く。
type Asker struct {
	// Problem は名前を確定できない理由。空なら確定できる
	Problem func(name string) string

	nameOpen, sureOpen *ui.Signal[bool]
	value              *ui.Signal[string]
	name               struct {
		title, ok string
		done      func(string)
	}
	sure struct {
		title, body, ok string
		done            func()
	}
}

func NewAsker(problem func(name string) string) *Asker {
	return &Asker{Problem: problem, nameOpen: ui.NewSignal(false), sureOpen: ui.NewSignal(false), value: ui.NewSignal("")}
}

// Name は名前を入力するダイアログを開く。
func (k *Asker) Name(title, initial, ok string, done func(string)) {
	k.name.title, k.name.ok, k.name.done = title, ok, done
	k.value.Set(initial)
	k.nameOpen.Set(true)
}

// Confirm は確認のダイアログを開く。ok は操作の名前。
func (k *Asker) Confirm(title, body, ok string, done func()) {
	k.sure.title, k.sure.body, k.sure.ok, k.sure.done = title, body, ok, done
	k.sureOpen.Set(true)
}

// Close は開いているダイアログを、何もせずに閉じる。
func (k *Asker) Close() {
	k.nameOpen.Set(false)
	k.sureOpen.Set(false)
}

func (k *Asker) View() {
	ui.Dialog(k.nameOpen, func(panel ui.Element) {
		c := k.name
		panel.Label(c.title).Style(DialogPanel, s.Width(420))
		ui.Text(c.title).Style(s.FontSize(FsTitle), s.FontWeight(s.Bold))
		problem := ui.NewMemo(func() string { return k.Problem(k.value.Get()) })
		submit := func() {
			if problem.Peek() != "" {
				return
			}
			k.nameOpen.Set(false)
			c.done(strings.TrimSpace(k.value.Peek()))
		}
		in := ui.TextInput(k.value).Placeholder("名前").OnSubmit(submit)
		in.Label("名前").Style(InputBox, s.Width(s.Fill))
		ui.Current().After(30*time.Millisecond, func() { in.Focus() })
		ui.Show(func() bool { return problem.Get() != "" && k.value.Get() != "" }, func() {
			ui.Text(problem).Style(s.FontSize(FsMeta), s.TextColor(Danger))
		})
		ui.Row().Style(DialogFoot).Children(func() {
			ui.Button("キャンセル").Style(TextButton).OnClick(func() { k.nameOpen.Set(false) })
			ui.Button(c.ok).Style(PrimaryButton).Disabled(func() bool { return problem.Get() != "" }).OnClick(submit)
		})
	})
	ui.Dialog(k.sureOpen, func(panel ui.Element) {
		c := k.sure
		panel.Label(c.title).Style(DialogPanel, s.Width(440))
		ui.Text(c.title).Style(DialogTitle)
		if c.body != "" {
			ui.Text(c.body).Style(s.FontSize(FsBody), s.TextColor(Ink2), s.LineHeight(1.6))
		}
		ui.Row().Style(DialogFoot).Children(func() {
			ui.Button("キャンセル").Style(TextButton).OnClick(func() { k.sureOpen.Set(false) })
			ui.Button(c.ok).Style(DangerButton).OnClick(func() {
				k.sureOpen.Set(false)
				c.done()
			})
		})
	})
}

// ToastAction は知らせのボタン。
type ToastAction struct {
	Label string
	Run   func()
}

// Toasts は操作を並べられる知らせ。myGo の知らせは操作を 1 つしか持てないため、ここに控えて View で並べる。
type Toasts struct{ actions map[string][]ToastAction }

func NewToasts() *Toasts { return &Toasts{actions: map[string][]ToastAction{}} }

var toastButton = s.Of(TextButton, s.Height(HSide), s.Background(s.Palette.InverseText.Alpha(0.1)), s.TextColor(s.Palette.InverseText),
	s.Hover(s.Background(s.Palette.InverseText.Alpha(0.17))), s.Pressed(s.Background(s.Palette.InverseText.Alpha(0.22))))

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

// View は知らせを出す層。myGo の知らせと同じ見た目で作る。
func (t *Toasts) View() {
	ui.ToastViewportBase(func(v ui.Element) {
		v.Style(s.AlignSelf(s.Center), s.Margin(s.AutoMargin, 16, 16), s.Gap(8), s.Align(s.Center))
	}, func(p ui.ToastParts) {
		p.Root.Style(RowC, s.Gap(12), s.Padding(8, 14), s.Radius(RField), s.MaxWidth(520), s.Background(s.Palette.Inverse), s.TextColor(s.Palette.InverseText),
			s.Shadow(s.BoxShadow{Y: 4, Blur: 16, Color: s.RGBA(0, 0, 0, 0.2)}))
		ui.Text(p.Title).Style(s.Grow(1), s.FontWeight(s.Medium), s.SingleLine(false))
		button := func(label string, run func()) {
			p.CloseButton().Label(label).OnClick(func() {
				p.Dismiss()
				run()
			}).Style(toastButton).Children(func() { ui.Text(label) })
		}
		if p.Action != "" {
			button(p.Action, p.OnAction)
		}
		for _, x := range t.actions[p.ID] {
			button(x.Label, x.Run)
		}
	})
}
