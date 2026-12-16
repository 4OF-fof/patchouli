package main

import "github.com/egoist/mygo"

const (
	placeKey  = "main"
	placeFile = "window-state.json"
)

// mainPlace はメインのウィンドウの位置の保存先。
// myGo が覚えるのは最大化していないときの位置なので、最大化したまま別のモニターへ移して閉じると、次は元のモニターで開く。
// 最大化か全画面で閉じたときは、位置を閉じたモニターの中へ移して残す。
type mainPlace struct{ at mygo.WindowState }

func loadPlace() *mainPlace {
	all := map[string]mygo.WindowState{}
	loadJSON(placeFile, &all)
	return &mainPlace{all[placeKey]}
}

// wide は最大化か全画面で閉じたか。
func (p *mainPlace) wide() bool { return p.at.Width > 0 && (p.at.Maximized || p.at.FullScreen) }

func (p *mainPlace) rect() mygo.Rectangle {
	return mygo.Rectangle{X: p.at.X, Y: p.at.Y, Width: p.at.Width, Height: p.at.Height}
}

// LoadWindowStates は最大化か全画面で閉じたときには何も返さず、options に任せる。
// 移した位置にはピクセルの値がなく、モニターごとに拡大率が違うと myGo がプライマリの中央に置いてしまう。
func (p *mainPlace) LoadWindowStates() (map[string]mygo.WindowState, error) {
	if p.wide() {
		return nil, nil
	}
	return map[string]mygo.WindowState{placeKey: p.at}, nil
}

func (p *mainPlace) SaveWindowStates(states map[string]mygo.WindowState) error {
	p.at = states[placeKey]
	return saveJSON(placeFile, states)
}

// options は最大化か全画面で閉じたときの位置を opts に入れる。一覧には全画面を終える操作がないので、全画面では開かない。
func (p *mainPlace) options(opts mygo.WindowOptions) mygo.WindowOptions {
	opts.StateKey = placeKey
	if p.wide() {
		r := p.rect()
		at := inside(mygo.Screen.DisplayMatching(r).WorkArea, r)
		opts.Position, opts.Width, opts.Height, opts.Maximized = &at, r.Width, r.Height, p.at.Maximized
	}
	return opts
}

// follow は w を閉じたときのモニターを覚える。myGo は OnClose と OnClosed の間に位置を保存するので、移すのは OnClosed で行う。
func (p *mainPlace) follow(w *mygo.Window) {
	var area mygo.Rectangle
	w.OnClose(func(*mygo.CloseEvent) { area = mygo.Screen.DisplayMatching(w.Bounds()).WorkArea })
	w.OnClosed(func() {
		if !p.wide() || area.Width == 0 {
			return
		}
		r := p.rect()
		from := mygo.Screen.DisplayMatching(r).WorkArea
		r.X, r.Y = r.X-from.X+area.X, r.Y-from.Y+area.Y
		at := inside(area, r)
		_ = p.SaveWindowStates(map[string]mygo.WindowState{placeKey: {
			X: at.X, Y: at.Y, Width: r.Width, Height: r.Height, Maximized: p.at.Maximized, FullScreen: p.at.FullScreen,
		}})
	})
}

// inside は r を area からはみ出さない所へずらした位置。
func inside(area, r mygo.Rectangle) mygo.Point {
	return mygo.Point{
		X: max(area.X, min(r.X, area.X+area.Width-r.Width)),
		Y: max(area.Y, min(r.Y, area.Y+area.Height-r.Height)),
	}
}
