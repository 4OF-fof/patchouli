package main

import (
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/protocol"
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

var (
	webAddress = s.Of(rowC, s.Gap(6), s.Grow(1), s.Basis(0), s.MinWidth(0), s.Height(24), s.Padding(0, 8), s.Radius(rSm),
		s.FontSize(fsControl), s.TextColor(cMuted), s.Background(cCard), pressFace)
	webButton = s.Of(iconButton, s.Width(24), s.Height(24))
)

// hOpenRow はページのサムネイルの下に置く「ブラウザで開く」の行の高さ。
const hOpenRow = 64

// webPage はビューアに出しているページ。
type webPage struct {
	a    *App
	lib  string
	vs   *viewerState
	from string
	// tube は YouTube のプレーヤーか
	tube bool
	view *ui.Signal[*mygo.WebView]
	// drawn は初めのページが描かれたか。それまではサムネイルを出しておく
	drawn   *ui.Signal[bool]
	problem *ui.Signal[string]
	at      *ui.Signal[webAt]
	ask     *ui.Signal[*webAsk]
}

// webAt はページの中で移動した先と、その前後に移れるか。
type webAt struct {
	url           string
	back, forward bool
}

// webAsk はページが外へ開こうとしている URL。file はダウンロード。
type webAsk struct {
	url  string
	file bool
}

// webView はショートカットの指すページ。内蔵ブラウザで開くライブラリでは、YouTube の動画は埋め込みのプレーヤーだけを出し、ほかは上にアドレスの行を付ける。
func (a *App) webView(it *Item, vs *viewerState, none func()) {
	type shown struct {
		link  string
		inner bool
	}
	ui.DynamicOn(func() shown { return shown{it.Data.Get().URL, !a.browserOf(it.Lib).Outside} }, func(sh shown) {
		link := sh.link
		if !canOpen(link) {
			none()
			return
		}
		if !sh.inner {
			a.outsideView(it, vs, link)
			return
		}
		id := youtubeID(link)
		if id != "" {
			link = playerScheme + "://localhost/?v=" + id
		}
		p := &webPage{
			a: a, lib: it.Lib, vs: vs, from: link, tube: id != "", view: ui.NewSignal[*mygo.WebView](nil), drawn: ui.NewSignal(false),
			problem: ui.NewSignal(""), at: ui.NewSignal(webAt{url: link}), ask: ui.NewSignal[*webAsk](nil),
		}
		vs.web.Set(p)
		ui.OnCleanup(func() {
			if vs.web.Peek() == p {
				vs.web.Set(nil)
			}
		})
		l := a.lib(it.Lib)
		p.load(l != nil && l.Info.Peek().Secret)
		ui.DialogFor(p.ask, p.askDialog)
		inset := func() ui.Rect {
			st := vs.stage.Get()
			return ui.Rect{Y: hStageHead, W: max(st.Width-2*vs.pad.x, 0), H: max(st.Height-hStageHead-vs.pad.bottom, 0)}
		}
		if id != "" {
			inset = playerFrame(vs)
		}
		frame := func() ui.Rect {
			if vs.bare() {
				st := vs.stage.Get()
				return ui.Rect{W: st.Width, H: st.Height}
			}
			return inset()
		}
		a.mediaBox(it, vs, frame, nil, func() {
			r := ui.Untrack(frame)
			a.thumbPic(it, max(r.W, r.H), nil, id == "", func() { a.tile(it) })
			p.show()
		})
		if id == "" {
			ui.Show(func() bool { return !vs.bare() }, func() { p.head(true) })
		}
	})
}

// outsideView は内蔵ブラウザで開かないライブラリのページ。アドレスの行の下にサムネイルを出し、その下に外部ブラウザで開くボタンを置く。
func (a *App) outsideView(it *Item, vs *viewerState, link string) {
	p := &webPage{a: a, lib: it.Lib, vs: vs, from: link, at: ui.NewSignal(webAt{url: link})}
	shape := func() float32 {
		if d := it.Data.Get(); d.Width > 0 && d.Height > 0 {
			return aspectOf(d)
		}
		return 16.0 / 9
	}
	frame := func() ui.Rect {
		st := vs.stage.Get()
		room := ui.Size{Width: max(st.Width-2*vs.pad.x, 0), Height: max(st.Height-hStageHead-vs.pad.bottom, 0)}
		x, _, w, h := fitIn(ui.Size{Width: room.Width, Height: max(room.Height-hOpenRow, 0)}, shape())
		return ui.Rect{X: x, Y: hStageHead + (room.Height-h-hOpenRow)/2, W: w, H: h}
	}
	a.mediaBox(it, vs, frame, nil, func() {
		r := ui.Untrack(frame)
		a.thumbPic(it, max(r.W, r.H), nil, youtubeID(link) == "", func() { a.tile(it) })
	})
	ui.Row().Style(center, s.Position(s.Absolute), s.Left(vs.pad.x), s.Right(vs.pad.x), s.Height(hOpenRow),
		s.Dynamic(func() s.Attr { r := frame(); return s.Top(r.Y + r.H) })).Children(func() {
		ui.PrimaryButton("ブラウザで開く").OnClick(func() { a.openURL(vs.ctx, it.Lib, link) })
	})
	p.head(false)
}

// playerFrame は 16:9 のまま項目の置き場所に収めた枠。
func playerFrame(vs *viewerState) func() ui.Rect {
	return func() ui.Rect {
		st := vs.stage.Get()
		x, y, w, h := fitIn(ui.Size{Width: max(st.Width-2*vs.pad.x, 0), Height: max(st.Height-vs.pad.top-vs.pad.bottom, 0)}, 16.0/9)
		return ui.Rect{X: x, Y: vs.pad.top + y, W: w, H: h}
	}
}

// private は秘匿ライブラリのページのセッション。Cookie や履歴をディスクに残さない。
var private = mygo.NewEphemeralSession()

// load は項目が置き場所に着いてから WebView を作り、ページを読む。
func (p *webPage) load(secret bool) {
	var stops []func()
	ui.OnCleanup(func() {
		for _, stop := range stops {
			stop()
		}
		// 閉じる動きのあいだは出しておく。先に閉じると、ページの枠に穴が空く
		if v := p.view.Peek(); v != nil {
			v.Page().SetAudioMuted(true)
			p.vs.ctx.After(2*landing, v.Destroy)
		}
	})
	stops = append(stops, p.vs.ctx.After(landing, func() {
		win := p.vs.window()
		if win == nil {
			return
		}
		opts := mygo.WebViewOptions{URL: p.from, Page: mygo.PageOptions{Untrusted: true, PinchZoom: true, ZoomControl: true}}
		if secret {
			opts.Page.Session = private
		}
		v, err := win.NewWebView(opts)
		if err != nil {
			p.problem.Set(err.Error())
			return
		}
		p.listen(v.Page())
		p.view.Set(v)
		var watch func()
		watch = func() {
			p.sync()
			stops = append(stops[:1], p.vs.ctx.After(400*time.Millisecond, watch))
		}
		watch()
	}))
}

func (p *webPage) listen(page *mygo.Page) {
	drawn := func() {
		p.problem.Set("")
		p.drawn.Set(true)
		p.sync()
	}
	page.OnDOMReady(drawn)
	page.OnDidFinishLoad(drawn)
	page.OnRenderProcessGone(func(string) {
		p.drawn.Set(false)
		p.problem.Set("ページの表示処理が停止しました")
	})
	page.OnWillNavigate(func(e *mygo.NavigateEvent) {
		if !canOpen(e.URL) && !strings.HasPrefix(e.URL, "blob:") {
			e.PreventDefault()
		}
	})
	page.SetWindowOpenHandler(func(r mygo.WindowOpenRequest) *mygo.WindowOptions {
		if r.UserInitiated {
			p.askFor(webAsk{url: r.URL})
		}
		return nil
	})
	page.OnWillDownload(func(e *mygo.DownloadEvent) {
		e.PreventDefault()
		p.askFor(webAsk{url: e.URL, file: true})
	})
}

func (p *webPage) askFor(q webAsk) {
	if canOpen(q.url) && p.ask.Peek() == nil {
		p.ask.Set(&q)
	}
}

// sync はページの中で移動した先を読む。ページを読み直さない移動は知らせが来ないので、出しているあいだ繰り返し読む。
func (p *webPage) sync() {
	v := p.view.Peek()
	if v == nil || v.IsDestroyed() {
		return
	}
	if at := (webAt{url: v.Page().URL(), back: v.Page().CanGoBack(), forward: v.Page().CanGoForward()}); canOpen(at.url) {
		p.at.Set(at)
	}
}

// travel はページの履歴を 1 つ戻る（d が -1）・進む（d が 1）。
func (p *webPage) travel(d int) {
	v := p.view.Peek()
	switch {
	case v == nil:
	case d < 0:
		v.Page().GoBack()
	default:
		v.Page().GoForward()
	}
}

func (p *webPage) reload() {
	v := p.view.Peek()
	switch {
	case v == nil:
	case p.drawn.Peek():
		v.Page().Reload()
	default:
		p.problem.Set("")
		_ = v.Page().LoadURL(p.at.Peek().url)
	}
}

func (p *webPage) show() {
	ui.Show(func() bool { return p.drawn.Get() && p.view.Get() != nil }, func() {
		// ページが使わなかったキーのうち、前後の項目へ移るキーなどはビューアに渡さない。読んでいる途中で項目が変わらないようにする
		ui.WebView(p.view.Peek()).Style(absFill, fadeSwap).OnKey(func(ev ui.KeyEvent) bool {
			switch ev.Key {
			case ui.KeyEscape, ui.KeyBack, ui.KeyForward:
				return false
			}
			return ev.Mods&^ui.Shift == 0
		})
	})
	ui.Show(func() bool { return p.problem.Get() != "" }, func() {
		ui.Column().Style(absFill, center, s.Background(cCard), fadeSwap).Children(func() {
			notice(icAlert, "ページの表示に失敗しました", p.problem.Peek(), "再読み込み", p.reload)
		})
	})
	slow := ui.NewSignal(false)
	ui.OnCleanup(p.vs.ctx.After(time.Second, func() { slow.Set(true) }))
	ui.Show(func() bool { return slow.Get() && !p.drawn.Get() && p.problem.Get() == "" }, func() {
		ui.Row().Style(s.Position(s.Absolute), s.Left(0), s.Right(0), s.Bottom(16), center).PassThrough(true).Children(func() {
			ui.Text("ページを読み込んでいます").Style(stageNote)
		})
	})
}

// head はページの上のアドレスの行。travel なら戻る・進む・再読み込みも置く。
func (p *webPage) head(travel bool) {
	ui.Row().Style(rowC, s.Position(s.Absolute), s.Left(p.vs.pad.x), s.Right(p.vs.pad.x), s.Top(0), s.Height(hStageHead), s.Gap(4)).Children(func() {
		if travel {
			back, forward := travelTips()
			ui.Box().Style(webButton).Tooltip(back).Disabled(func() bool { return !p.at.Get().back }).
				OnClick(func() { p.travel(-1) }).Children(func() { ui.Icon(icChevL) })
			ui.Box().Style(webButton).Tooltip(forward).Disabled(func() bool { return !p.at.Get().forward }).
				OnClick(func() { p.travel(1) }).Children(func() { ui.Icon(icChevR) })
			ui.Box().Style(webButton).Tooltip("再読み込み").OnClick(p.reload).Children(func() { ui.Icon(icReload).Style(s.FontSize(14)) })
		}
		p.address()
		ui.Box().Style(webButton).Tooltip("ブラウザで開く").
			OnClick(func() { p.a.openURL(p.vs.ctx, p.lib, p.at.Peek().url) }).Children(func() { ui.Icon(icGlobe).Style(s.FontSize(14)) })
	})
}

// address はいま出しているページの URL。押すとコピーする。
func (p *webPage) address() {
	copied := ui.NewSignal(false)
	undo := func() {}
	ui.OnCleanup(func() { undo() })
	parts := func() (host, rest string) {
		link := p.at.Get().url
		u, err := url.Parse(link)
		if err != nil || u.Host == "" {
			return link, ""
		}
		_, after, _ := strings.Cut(link, u.Host)
		if after == "/" {
			after = ""
		}
		return u.Host, after
	}
	ui.Row().Style(webAddress).Label("URL をコピー").Tooltip("URL をコピー").OnClick(func() {
		mygo.Clipboard.WriteText(p.at.Peek().url)
		undo()
		copied.Set(true)
		undo = p.vs.ctx.After(1500*time.Millisecond, func() { copied.Set(false) })
	}).Children(func() {
		ui.Icon(func() *ui.SVG {
			if copied.Get() {
				return icCheck
			}
			return icLink
		}).Style(s.FontSize(13), s.NoShrink(true)).ContentTransition(swapText)
		ui.Row().Style(s.MinWidth(0)).Children(func() {
			ui.Text(func() string { host, _ := parts(); return host }).Style(s.TextColor(cInk), s.FontWeight(s.Medium), s.NoShrink(true), oneLine)
			ui.Text(func() string { _, rest := parts(); return rest }).Style(s.MinWidth(0), oneLine)
		})
	})
}

func (p *webPage) askDialog(q *webAsk, panel ui.Element) {
	title := "ページが新しいウィンドウを開こうとしています"
	if q.file {
		title = "ページがファイルをダウンロードしようとしています"
	}
	panel.Label(title).Style(dlgPanel, s.Width(440))
	ui.Text(title).Style(dlgTitle)
	ui.Text(q.url).Style(s.FontSize(fsControl), s.TextColor(cMuted), s.LineHeight(1.6), s.MaxLines(4))
	ui.Row().Style(dlgFoot).Children(func() {
		ui.Button("キャンセル").OnClick(func() { p.ask.Set(nil) })
		ui.PrimaryButton("ブラウザで開く").OnClick(func() {
			p.ask.Set(nil)
			p.a.openURL(p.vs.ctx, p.lib, q.url)
		})
	})
}

// playerScheme は YouTube のプレーヤーを埋め込んだページのスキーム。プレーヤーは埋め込み元のないページでは再生できない。
const playerScheme = "voile-player"

const playerPage = `<!doctype html><meta charset="utf-8"><title>YouTube</title>
<style>html,body,iframe{display:block;width:100%%;height:100%%;margin:0;border:0;background:#000}</style>
<iframe src="https://www.youtube-nocookie.com/embed/%s" title="YouTube" allow="autoplay; encrypted-media; fullscreen; picture-in-picture" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>`

var videoID = regexp.MustCompile(`^[\w-]+$`)

// servePlayer はウィンドウを作る前に呼ぶ。
func servePlayer() error {
	return protocol.HandleFunc(playerScheme, func(w http.ResponseWriter, r *http.Request) {
		id := r.URL.Query().Get("v")
		if !videoID.MatchString(id) {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprintf(w, playerPage, id)
	})
}

// youtubeID は YouTube の動画の URL が指す動画の ID。動画の URL でなければ空。
func youtubeID(link string) string {
	u, err := url.Parse(link)
	if err != nil {
		return ""
	}
	host := strings.ToLower(u.Hostname())
	first, rest, _ := strings.Cut(strings.TrimPrefix(u.Path, "/"), "/")
	id := ""
	switch {
	case host == "youtu.be":
		id = first
	case host != "youtube.com" && !strings.HasSuffix(host, ".youtube.com"):
	case first == "watch":
		id = u.Query().Get("v")
	case first == "shorts" || first == "embed" || first == "live":
		id, _, _ = strings.Cut(rest, "/")
	}
	if !videoID.MatchString(id) {
		return ""
	}
	return id
}
