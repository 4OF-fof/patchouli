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

// PaneLook は枠の見た目と寸法。
type PaneLook struct {
	// TitleHeight は上の帯の高さ、ButtonSize は帯のボタンの一辺
	TitleHeight, ButtonSize float32
	// SideWidth は左の列の幅、AsideWidth は右の列の既定で最も狭い幅、MainMin は右の列を広げても真ん中に残す幅、GripWidth は右の列の幅を変えるつまみの幅
	SideWidth, AsideWidth, MainMin, GripWidth float32
	// 面の地と線。Foot は右の列の下端の操作の余白も持つ
	Bar, Side, Main, Aside, Foot s.Attr
	// Grip はつまみ、GripOn はつまんでいるあいだに重ねる
	Grip, GripOn s.Attr
	// Button は帯のアイコンのボタン、ButtonOn は開いている列のボタンに重ねる
	Button, ButtonOn s.Attr
	// Move は列の開閉の動き
	Move ui.Animation
}

// Panes は左右の列の開閉と幅。値はアプリの設定が持ち、ここは読み書きの口だけを受け取る。
type Panes struct {
	Look                    PaneLook
	SideOpen, AsideOpen     func() bool
	ToggleSide, ToggleAside func()
	// Width は右の列の保存した幅で、0 なら既定の幅。SaveWidth は幅を変え終えたときに呼ぶ
	Width     func() float32
	SaveWidth func(float32)
	// Full は、上の帯と左右の列を隠して真ん中だけを出すか。nil なら隠さない
	Full func() bool

	drag *ui.Signal[float32]
	ctx  *ui.Context
}

// Bind は画面を作り始めるときに 1 回呼ぶ。
func (p *Panes) Bind() {
	p.ctx = ui.Current()
	p.drag = ui.NewSignal[float32](0)
}

// Frame はページを、上の帯と真ん中と右の列に並べる。左の列は Side で、この上に重ねる。
func (p *Panes) Frame(pg Page) {
	bar := ui.Current().TitleBar()
	// glide は左右の列の開閉で端が動く面
	glide := &ui.Transition{Animation: p.Look.Move, Position: true, Width: true}
	ui.Column().Style(Full).Children(func() {
		ui.Show(p.framed, func() {
			ui.Row().DragWindow().Style(RowC, s.Height(p.Look.TitleHeight), s.NoShrink(true), s.Gap(4), p.Look.Bar, s.Dynamic(func() s.Attr { return s.Padding(0, bar.Get().Right+8, 0, 0) })).Children(func() {
				ui.Row().Style(RowC, s.Gap(8), s.Grow(1), s.Basis(0), s.MinWidth(0), s.Padding(0, 8, 0, 0), ui.Animate(glide), s.Dynamic(func() s.Attr {
					left := leadLeft(bar.Get()) + 3*(p.Look.ButtonSize+4) + 4
					if p.SideOpen() {
						left = p.Look.SideWidth + 16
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
		})
		ui.Row().Style(s.Grow(1), s.MinHeight(0), s.Align(s.Stretch)).Children(func() {
			mid := ui.Column().Style(s.Grow(1), s.Basis(0), s.MinWidth(0), s.Height(s.Fill), p.Look.Main, ui.Animate(glide), s.When(p.dragging, ui.Animate(nil)),
				s.Dynamic(func() s.Attr { return s.Margin(0, 0, 0, p.Left()) }))
			if pg.OnMain != nil {
				pg.OnMain(mid)
			}
			mid.Children(pg.Body)
			if pg.Aside == nil {
				return
			}
			built := false
			ui.Show(func() bool { return p.framed() && p.AsideOpen() }, func() {
				// ページを移ったときに出す列は、滑り込ませない
				ui.Column().Style(s.NoShrink(true), s.Height(s.Fill), p.Look.Aside, ui.Animate(&ui.Transition{Animation: p.Look.Move, Pose: true}),
					s.Width(p.AsideWidth), s.When(built, s.Enter(s.X(ui.Untrack(p.AsideWidth))))).Children(func() {
					ui.Column().Style(s.Grow(1), s.MinHeight(0)).Children(pg.Aside)
					if pg.Foot != nil {
						ui.Column().Style(s.NoShrink(true), p.Look.Foot).Children(pg.Foot)
					}
					p.grip()
				})
			})
			built = true
		})
	})
}

// Side は左の列。Frame のあとに置いて、上に重ねる。
func (p *Panes) Side(body func()) {
	w := p.Look.SideWidth
	ui.Show(func() bool { return p.framed() && p.SideOpen() }, func() {
		ui.Column().Style(s.Position(s.Absolute), s.Top(0), s.Bottom(0), s.Left(0), s.Width(w), p.Look.Side,
			ui.Animate(&ui.Transition{Animation: p.Look.Move, Pose: true}), s.Enter(s.X(-w)), s.Exit(s.X(-w))).Children(body)
	})
}

func (p *Panes) framed() bool { return p.Full == nil || !p.Full() }

// Left・Right は出ている列の幅。
func (p *Panes) Left() float32 {
	if p.framed() && p.SideOpen() {
		return p.Look.SideWidth
	}
	return 0
}

func (p *Panes) Right() float32 {
	if p.framed() && p.AsideOpen() {
		return p.AsideWidth()
	}
	return 0
}

// AsideWidth は右の列の幅。どのページでも同じ幅にする。
func (p *Panes) AsideWidth() float32 {
	w := cmp.Or(p.drag.Get(), p.Width(), p.Look.AsideWidth)
	return max(p.Look.AsideWidth, min(w, p.ctx.Size().Get().Width-p.Left()-p.Look.MainMin))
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
	ui.Box().Style(s.Position(s.Absolute), s.Top(0), s.Bottom(0), s.Left(0), s.Width(p.Look.GripWidth), s.ZIndex(5), s.Cursor(s.CursorResizeEW),
		p.Look.Grip, s.When(p.dragging, p.Look.GripOn)).OnPointer(func(e ui.PointerEvent) {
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
	ui.Box().Style(p.Look.Button, s.When(p.AsideOpen, p.Look.ButtonOn)).Label("右の列").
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

// leadLeft は左上のボタンの左端。ウィンドウのボタンが左にあるときは、その右に置く。
func leadLeft(bar ui.TitleBar) float32 { return max(8, bar.Left) }

// LeadButtons は左の列の開閉と戻る・進むのボタン。ウィンドウの左上に置き、列を開閉してもページを移っても出したままにする。
// can は d の向きに移れるか、travel は移る。
func (p *Panes) LeadButtons(can func(d int) bool, travel func(d int)) {
	bar := ui.Current().TitleBar()
	ui.Show(p.framed, func() {
		ui.Row().Style(RowC, s.Gap(4), s.Position(s.Absolute), s.Top((p.Look.TitleHeight-p.Look.ButtonSize)/2), s.Dynamic(func() s.Attr { return s.Left(leadLeft(bar.Get())) })).Children(func() {
			ui.Box().Style(p.Look.Button).Label("サイドバー").Tooltip(func() string {
				if p.SideOpen() {
					return "サイドバーを隠す（Ctrl B）"
				}
				return "サイドバーを表示（Ctrl B）"
			}).OnClick(p.ToggleSide).Children(func() { ui.Icon(IcSidebar).Style(s.FontSize(16)) })
			back, forward := TravelTips()
			button := func(icon *ui.SVG, tip string, d int) {
				ui.Box().Style(p.Look.Button).Label(tip).Tooltip(tip).Disabled(func() bool { return !can(d) }).
					OnClick(func() { travel(d) }).Children(func() { ui.Icon(icon).Style(s.FontSize(16)) })
			}
			button(IcChevL, back, -1)
			button(IcChevR, forward, 1)
		})
	})
}
