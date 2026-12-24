package kit

import (
	"cmp"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// Page はページの中身。上の帯・真ん中・右の列に分けて Panes.Frame に渡す。
type Page struct {
	// Head は帯の左に出す名前・道筋・件数、Actions は帯の右に出す検索・追加などのページの操作
	Head, Actions func()
	// Status は Actions と右の列のボタンの間に、どのページでも出すもの
	Status func()
	Body   func()
	// Aside は右の列の中身。nil のページでは右の列を出さない
	Aside func()
	// Foot は右の列の下端に固定する操作
	Foot func()
	// OnMain は真ん中の面に付けるもの。ファイルのドロップなど
	OnMain func(ui.Element)
}

// Panes は左右の列の開閉と幅。値はアプリの設定が持ち、ここは読み書きの口だけを受け取る。
type Panes struct {
	SideOpen, AsideOpen     func() bool
	ToggleSide, ToggleAside func()
	// Width は右の列の保存した幅で、0 なら既定の幅。SaveWidth は幅を変え終えたときに呼ぶ
	Width     func() float32
	SaveWidth func(float32)

	drag *ui.Signal[float32]
	ctx  *ui.Context
}

// Glide は左右の列の開閉で端が動く面。
var Glide = ui.Transition{Animation: MoveSoft, Position: true, Width: true}

var (
	Bar      = s.Of(RowC, s.Height(HTitle), s.NoShrink(true), s.Gap(4), s.Background(Paper), s.BorderWidth(0, 0, 1, 0), s.BorderColor(Line))
	BarTitle = s.Of(s.FontSize(FsTitle), s.FontWeight(s.Bold), s.TextColor(Ink), OneLine)
	BarCrumb = s.Of(s.FontSize(FsControl), s.TextColor(Muted), OneLine)

	mainPane = s.Of(s.Grow(1), s.Basis(0), s.MinWidth(0), s.Height(s.Fill), s.Background(Paper))
	asideBox = s.Of(s.NoShrink(true), s.Height(s.Fill), s.Background(Paper), s.BorderWidth(0, 0, 0, 1), s.BorderColor(Line),
		ui.Animate(&ui.Transition{Animation: MoveSoft, Pose: true}))
	asideEdge = s.Of(s.Position(s.Absolute), s.Top(0), s.Bottom(0), s.Left(0), s.Width(WGrip), s.ZIndex(5), s.Cursor(s.CursorResizeEW),
		s.BorderWidth(0, 0, 0, 2), s.BorderColor(Transparent), s.Hover(s.BorderColor(Accent)))
	// AsideFoot は右の列の下端に固定する操作の余白
	AsideFoot = s.Of(s.NoShrink(true), s.Padding(12, 16, 16), s.Gap(8), s.BorderWidth(1, 0, 0, 0), s.BorderColor(Line))

	// AsidePad は右の列の中身の余白。中で送る列は、下端を広く空ける
	AsidePad = s.Of(s.Padding(14, 16, 24), s.Gap(8))
	// AsideFlush は節から始まる列の余白
	AsideFlush = s.Of(AsidePad, s.Padding(0, 16, 24), s.Margin(-1, 0, 0, 0))
	// AsideName は右の列の先頭に置く、選んでいるものの名前
	AsideName = s.Of(s.FontSize(FsName), s.FontWeight(s.Bold), s.TextColor(Ink), s.LineHeight(1.4), s.SingleLine(false))
)

// Bind は画面を作り始めるときに 1 回呼ぶ。
func (p *Panes) Bind() {
	p.ctx = ui.Current()
	p.drag = ui.NewSignal[float32](0)
}

// Frame はページを、上の帯と真ん中と右の列に並べる。左の列は Side で、この上に重ねる。
func (p *Panes) Frame(pg Page) {
	bar := ui.Current().TitleBar()
	ui.Column().Style(Full).Children(func() {
		ui.Row().DragWindow().Style(Bar, s.Dynamic(func() s.Attr { return s.Padding(0, bar.Get().Right+8, 0, 0) })).Children(func() {
			ui.Row().Style(RowC, s.Gap(8), s.Grow(1), s.Basis(0), s.MinWidth(0), s.Padding(0, 8, 0, 0), ui.Animate(&Glide), s.Dynamic(func() s.Attr {
				left := LeadLeft(bar.Get()) + 3*(HControl+4) + 4
				if p.SideOpen() {
					left = WSide + 16
				}
				return s.Margin(0, 0, 0, left)
			})).Children(pg.Head)
			if pg.Actions != nil {
				ui.Row().Style(RowC, s.Gap(6), s.NoShrink(true), s.Margin(0, 6, 0, 0)).Children(pg.Actions)
			}
			if pg.Status != nil {
				pg.Status()
			}
			if pg.Aside != nil {
				p.asideButton()
			}
		})
		ui.Row().Style(s.Grow(1), s.MinHeight(0), s.Align(s.Stretch)).Children(func() {
			mid := ui.Column().Style(mainPane, ui.Animate(&Glide), s.When(p.dragging, ui.Animate(nil)), s.Dynamic(func() s.Attr { return s.Margin(0, 0, 0, p.Left()) }))
			if pg.OnMain != nil {
				pg.OnMain(mid)
			}
			mid.Children(pg.Body)
			if pg.Aside == nil {
				return
			}
			built := false
			ui.Show(p.AsideOpen, func() {
				// ページを移ったときに出す列は、滑り込ませない
				ui.Column().Style(asideBox, s.Width(p.AsideWidth), s.When(built, s.Enter(s.X(ui.Untrack(p.AsideWidth))))).Children(func() {
					ui.Column().Style(s.Grow(1), s.MinHeight(0)).Children(pg.Aside)
					if pg.Foot != nil {
						ui.Column().Style(AsideFoot).Children(pg.Foot)
					}
					p.grip()
				})
			})
			built = true
		})
	})
}

// Left・Right は開いている列の幅。
func (p *Panes) Left() float32 {
	if p.SideOpen() {
		return WSide
	}
	return 0
}

func (p *Panes) Right() float32 {
	if p.AsideOpen() {
		return p.AsideWidth()
	}
	return 0
}

// AsideWidth は右の列の幅。どのページでも同じ幅にする。
func (p *Panes) AsideWidth() float32 {
	w := cmp.Or(p.drag.Get(), p.Width(), WAside)
	return max(WAside, min(w, p.ctx.Size().Get().Width-p.Left()-WMainMin))
}

// ShowAside は閉じている右の列を開く。
func (p *Panes) ShowAside() {
	if !ui.Untrack(p.AsideOpen) {
		p.ToggleAside()
	}
}

func (p *Panes) dragging() bool { return p.drag.Get() > 0 }

// grip は右の列の幅を変えるつまみ。ダブルクリックで既定の幅に戻す。
func (p *Panes) grip() {
	held := false
	var from, width float32
	keep := func(w float32) {
		if ui.Untrack(p.Width) != w {
			p.SaveWidth(w)
		}
		p.drag.Set(0)
	}
	// ドラッグの途中で列が消えると、離した知らせが来ない
	ui.OnCleanup(func() { p.drag.Set(0) })
	ui.Box().Style(asideEdge, s.When(p.dragging, s.BorderColor(Accent))).OnPointer(func(e ui.PointerEvent) {
		switch e.Kind {
		case ui.PointerPress:
			if e.Button != 0 {
				return
			}
			if held = e.Clicks < 2; held {
				from, width = e.Window.X, ui.Untrack(p.AsideWidth)
				return
			}
			p.ctx.DisableAnimations()
			keep(0)
		case ui.PointerMove:
			if held && (e.Window.X != from || p.drag.Peek() > 0) {
				p.drag.Set(max(1, width+from-e.Window.X))
			}
		case ui.PointerRelease, ui.PointerCancel:
			if held && p.drag.Peek() > 0 {
				keep(ui.Untrack(p.AsideWidth))
			}
			held = false
		}
	})
}

func (p *Panes) asideButton() {
	ui.Box().Style(IconButton, s.When(p.AsideOpen, IconButtonOn)).Label("右の列").
		Tooltip(func() string {
			if p.AsideOpen() {
				return "右の列を隠す（Ctrl I）"
			}
			return "右の列を表示（Ctrl I）"
		}).
		OnClick(p.ToggleAside).Children(func() { ui.Icon(IcAside).Style(s.FontSize(16)) })
}

// Shortcuts は列の開閉のショートカット。
func (p *Panes) Shortcuts() {
	ui.Shortcut(ui.Cmd, ui.KeyB, p.ToggleSide)
	ui.Shortcut(ui.Cmd, ui.KeyI, p.ToggleAside)
}

// LeadLeft は左上のボタンの左端。ウィンドウのボタンが左にあるときは、その右に置く。
func LeadLeft(bar ui.TitleBar) float32 { return max(8, bar.Left) }

// LeadButtons は左の列の開閉と戻る・進むのボタン。ウィンドウの左上に置き、列を開閉してもページを移っても出したままにする。
// can は d の向きに移れるか、travel は移る。
func (p *Panes) LeadButtons(can func(d int) bool, travel func(d int)) {
	bar := ui.Current().TitleBar()
	ui.Row().Style(RowC, s.Gap(4), s.Position(s.Absolute), s.Top((HTitle-HControl)/2), s.Dynamic(func() s.Attr { return s.Left(LeadLeft(bar.Get())) })).Children(func() {
		ui.Box().Style(IconButton).Label("サイドバー").Tooltip(func() string {
			if p.SideOpen() {
				return "サイドバーを隠す（Ctrl B）"
			}
			return "サイドバーを表示（Ctrl B）"
		}).OnClick(p.ToggleSide).Children(func() { ui.Icon(IcSidebar).Style(s.FontSize(16)) })
		back, forward := TravelTips()
		button := func(icon *ui.SVG, tip string, d int) {
			ui.Box().Style(IconButton).Label(tip).Tooltip(tip).Disabled(func() bool { return !can(d) }).
				OnClick(func() { travel(d) }).Children(func() { ui.Icon(icon).Style(s.FontSize(16)) })
		}
		button(IcChevL, back, -1)
		button(IcChevR, forward, 1)
	})
}

// BarHead は帯の名前と道筋と件数。crumb を押すと up を呼ぶ。tools は名前の横に並べる、開いているものへの操作。
func BarHead(title func() string, crumb string, up, tools func(), count func() string) {
	if crumb != "" {
		ui.Text(crumb).Style(BarCrumb, s.NoShrink(true), s.Cursor(s.CursorPointer), s.Hover(s.TextColor(Ink))).Label(crumb + "の一覧に戻る").OnClick(up)
		ui.Icon(IcChevR).Style(s.FontSize(12), s.TextColor(Faint), s.NoShrink(true))
	}
	ui.Text(title).Style(BarTitle, s.MinWidth(0))
	if tools != nil {
		BarTools(tools)
	}
	if count != nil {
		ui.Text(count).Style(BarCrumb, s.MinWidth(0), s.Shrink(1e6))
	}
}

// BarTools は帯の名前の横に並べるアイコンのボタン。
func BarTools(tools func()) {
	ui.Row().Style(RowC, s.Gap(4), s.NoShrink(true)).Children(tools)
}

// BarMenu は BarTools に置く「…」のボタン。
func BarMenu(label string, menu func(*ui.Menu)) {
	ui.Box().Style(IconButton).Label(label).PopoverMenuButton(menu, MenuStart).Children(func() { ui.Icon(IcMore).Style(s.FontSize(16)) })
}

// BarSearch は帯の検索欄。ウィンドウが狭いときは縮める。
func BarSearch(query *ui.Signal[string], label string) {
	ctx := ui.Current()
	ui.SearchField(query).Placeholder(label).Style(InputBox, s.Width(180), s.NoShrink(true),
		s.When(func() bool { return ctx.Size().Get().Width < 1100 }, s.Width(132))).Label(label)
}

// AsideScroll は右の列の中身を、余白を付けて縦に送る。
func AsideScroll(body func()) {
	ui.ScrollView().Style(s.Grow(1), s.MinHeight(0)).Children(func() {
		ui.Column().Style(AsidePad).Children(body)
	})
}

// AsideSections は AsideScroll の、節から始まる列。先頭の節の線を、列の上の線に重ねて 1 本にする。
func AsideSections(body func()) {
	ui.ScrollView().Style(s.Grow(1), s.MinHeight(0)).Children(func() {
		ui.Column().Style(AsideFlush).Children(body)
	})
}

// EdgeScroll は余白 pad の付いた箱の中で縦に送る。送り棒を箱の端に出すため、左右の余白まで広げて、中身に同じ余白を付け直す。
func EdgeScroll(pad float32, style s.Attr, body func()) ui.Element {
	el := ui.ScrollView().Style(Bleed(pad), style)
	el.Children(func() {
		ui.Column().Style(s.Padding(0, pad)).Children(body)
	})
	return el
}

// Bleed は余白 pad の付いた箱の中の送る一覧を、左右の余白まで広げる。
func Bleed(pad float32) s.Attr { return s.Margin(0, -pad) }

// AsideNote は右の列に出すものがないときの文。
func AsideNote(text func() string) {
	ui.Box().Style(s.Grow(1), Center, s.Padding(24)).Children(func() {
		ui.Text(text).Style(s.FontSize(FsControl), s.TextColor(Muted), s.LineHeight(1.6), s.TextAlign(s.Center), s.SingleLine(false))
	})
}

// PageNote は真ん中に並べるものがないときの文と操作。
func PageNote(text string, action func()) {
	ui.Column().Style(s.Grow(1), Center, s.Padding(24), s.Gap(14)).Children(func() {
		ui.Text(text).Style(s.FontSize(FsBody), s.TextColor(Muted), s.LineHeight(1.6), s.TextAlign(s.Center), s.SingleLine(false))
		if action != nil {
			action()
		}
	})
}

// PageEmpty はページにまだ何もないときに、ないものの名前と最初の操作を出す。
func PageEmpty(icon *ui.SVG, title string, actions func()) {
	ui.Column().Style(s.Grow(1), Center, s.Padding(24), s.Gap(14)).Children(func() {
		ui.Icon(icon).Style(s.FontSize(36), s.TextColor(Faint))
		ui.Text(title).Style(s.MaxWidth(440), s.FontSize(FsName), s.FontWeight(s.Bold), s.TextColor(Ink), s.TextAlign(s.Center), s.SingleLine(false))
		if actions != nil {
			ui.Row().Style(RowC, s.Gap(8)).Children(actions)
		}
	})
}
