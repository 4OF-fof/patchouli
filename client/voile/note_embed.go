package main

import (
	"maps"
	"net/url"
	"strconv"
	"strings"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/4OF-fof/patchouli/sdk/go/core"
	"github.com/4OF-fof/patchouli/sdk/md"
)

const (
	// embedMaxH は埋め込んだ画像と動画のふだんの高さの上限
	embedMaxH = 675
	embedGap  = 8
	// siteIcon はページの画像がないときにコアがサムネイルにするサイトアイコンの一辺
	siteIcon = 128
)

// embedRow は埋め込みを並べる段。
var embedRow = s.Of(s.Width(s.Percent(100)), s.Direction(s.Horizontal), s.Wrap(true), s.Align(s.Start), s.Gap(embedGap))

// embedScale はリンク先の ?w=50% の割合。なければ 1。
func embedScale(dest string) float32 {
	_, query, _ := strings.Cut(dest, "?")
	v, ok := strings.CutPrefix(query, "w=")
	if n, err := strconv.Atoi(strings.TrimSuffix(v, "%")); ok && err == nil && n > 0 {
		return float32(n) / 100
	}
	return 1
}

type embedLook int

const (
	lookPicture embedLook = iota
	lookVideo
	lookAudio
	lookPage
)

// embeds は pics を並べた段。wide なら、本文の幅に収まらない画像と動画を noteWide まで左右に同じだけはみ出させる。
// place は押したときに元の行へカーソルを置く。読むだけのノートでは nil で、ページのカードは押すと開く。
func (h *noteHost) embeds(pics []md.Pic, wide bool, place func()) {
	all := make([]*embedPic, len(pics))
	for i, pic := range pics {
		all[i] = &embedPic{h: h, pic: pic, shown: ui.NewSignal[*ui.Bitmap](nil)}
		if id, ok := noteTarget(pic.Dest); ok {
			all[i].it = h.item(id)
		}
	}
	row := ui.Row().Style(embedRow)
	if wide {
		row.Style(s.NoShrink(true), s.Dynamic(func() s.Attr {
			text, most := h.vs.noteRoom()
			w := float32(embedGap * (len(all) - 1))
			for _, p := range all {
				w += p.width()
			}
			if len(all) > 1 {
				// 幅の端数で折り返さないようにする
				w++
			}
			w = min(max(w, text), most)
			return s.Of(s.Width(w), s.Margin(0, (text-w)/2))
		}))
	}
	row.Children(func() {
		for _, p := range all {
			h.embed(p, wide, place)
		}
	})
}

func (p *embedPic) look() embedLook {
	if p.it == nil {
		a := p.h.a
		_, inner := noteTarget(p.pic.Dest)
		if a.pagesAt.Get(); !inner && a.pages[p.pic.Dest] != nil {
			return lookPage
		}
		return lookPicture
	}
	d := p.it.Data.Get()
	switch k := kindOf(d); {
	case isShortcut(d) && canOpen(d.URL):
		return lookPage
	case k == KindVideo:
		return lookVideo
	case k == KindAudio:
		return lookAudio
	}
	return lookPicture
}

// width は本文の幅を超えてよい段での幅。大きさがまだわからない画像は 0。
func (p *embedPic) width() float32 {
	text, most := p.h.vs.noteRoom()
	scale := embedScale(p.pic.Dest)
	w := float32(0)
	switch p.look() {
	case lookVideo:
		w = embedMaxH * p.h.videoRatio(p.it)
	case lookPicture:
		w, _ = p.size()
	default:
		return text * min(scale, 1)
	}
	return min(min(w, most)*scale, most)
}

func (h *noteHost) embed(p *embedPic, wide bool, place func()) ui.Element {
	pic, it, look := p.pic, p.it, p.look
	pressed := func(ev ui.PointerEvent) {
		switch {
		case ev.Kind != ui.PointerPress:
		case ev.Button == 2 || ev.Button == 0 && ev.Mods&ui.Cmd != 0:
			h.open(pic.Dest)
		case place != nil:
			// 押した部品がフォーカスを取り終えてから移す
			h.vs.ctx.Post(place)
		case ev.Button == 0 && ui.Untrack(look) == lookPage:
			h.open(pic.Dest)
		}
	}
	scale := embedScale(pic.Dest)
	room := s.Percent(100 * min(scale, 1))
	if wide {
		room = s.Percent(100)
	}
	size := func(w float32) s.Attr {
		if wide {
			w = p.width()
		}
		return s.Width(w)
	}
	return ui.Box().Style(s.MaxWidth(room), s.Cursor(s.CursorDefault), s.Dynamic(func() s.Attr {
		switch look() {
		case lookVideo:
			return size(embedMaxH * h.videoRatio(it) * scale)
		case lookAudio, lookPage:
			across := s.Width(room)
			if wide {
				across = s.Width(p.width())
			}
			if look() == lookPage && place == nil {
				return s.Of(across, s.Cursor(s.CursorPointer))
			}
			return across
		}
		w, hh := p.size()
		if w == 0 {
			return s.MaxWidth(s.Percent(100))
		}
		return s.Of(size(w*scale), s.AspectRatio(w/max(hh, 1)))
	})).OnPointer(pressed).Children(func() {
		ui.DynamicOn(look, func(k embedLook) {
			switch k {
			case lookVideo:
				h.video(it, pic.Dest, pressed)
			case lookAudio:
				h.audio(it, pic.Dest, pressed)
			case lookPage:
				h.page(it, pic.Dest)
			default:
				p.view()
			}
		})
	})
}

// embedPic は画像の埋め込み。画像がなければ名前の札にする。
type embedPic struct {
	h     *noteHost
	it    *Item
	pic   md.Pic
	shown *ui.Signal[*ui.Bitmap]
}

// source は画像の読み元。
func (p *embedPic) source() picSource {
	switch _, inner := noteTarget(p.pic.Dest); {
	case p.it != nil:
		return p.h.a.pictureOf(p.it, p.it.Data.Get())
	case !inner && canOpen(p.pic.Dest) && ui.SafeToOpen(p.pic.Dest):
		return picSource{full: p.pic.Dest}
	}
	return picSource{}
}

// size はふだんの大きさ。わからなければ 0。
func (p *embedPic) size() (w, h float32) {
	if p.it != nil {
		d := p.it.Data.Get()
		w, h = float32(d.Width), float32(d.Height)
	}
	if w == 0 || h == 0 {
		b := p.shown.Get()
		if b == nil {
			return 0, 0
		}
		w, h = p.h.a.thumbs.sizeOf(p.source().full, b)
	}
	if h > embedMaxH {
		w, h = w*embedMaxH/h, embedMaxH
	}
	return w, h
}

func (p *embedPic) view() {
	a := p.h.a
	ui.Watch(p.source, func(src, _ picSource) {
		done := false
		load := func(path string, full bool) {
			show := func(b *ui.Bitmap) {
				switch {
				case b != nil && (full || !done):
					done = full
					p.shown.Set(b)
				case b == nil && full && p.it == nil:
					a.askPage(p.h.lib, path)
				}
			}
			if b := a.thumbs.Load(path, noteImageSide, a.post, show); b != nil {
				show(b)
			}
		}
		load(src.rough, false)
		load(src.full, true)
	})
	ui.Show(func() bool { w, _ := p.size(); return w > 0 }, func() {
		ui.Box().Style(fill, s.Radius(rMd), s.Overflow(s.Clip), s.Background(cCard)).Children(func() {
			ui.DynamicOn(p.shown.Get, func(b *ui.Bitmap) {
				if b != nil {
					ui.Image(b).Fit(ui.Contain).Style(absFill)
				}
			})
			if p.it != nil {
				a.cellBadge(p.it)
			}
		})
	}, func() {
		ui.Row().Style(rowC, s.Gap(8), s.Height(34), s.Padding(0, 12), s.Radius(rMd), s.Background(cCard), s.FontSize(fsControl), s.TextColor(cInk2)).Children(func() {
			name, icon := p.pic.Alt, icLink
			if _, inner := noteTarget(p.pic.Dest); inner && p.it == nil {
				name, icon = "リンク切れ", icLost
			} else if p.it != nil {
				name, icon = titleOf(p.it.Data.Peek()), kindIcon(kindOf(p.it.Data.Peek()))
			} else if name == "" {
				name = p.pic.Dest
			}
			ui.Icon(icon).Style(s.FontSize(15), s.TextColor(cMuted))
			ui.Text(name).Style(oneLine, s.MinWidth(0))
		})
	})
}

// pageInfo は画像として読めなかった URL のページ。
type pageInfo struct {
	title   string
	picture bool
	// lost はページを読めなかったか。次にノートを開いたときに読み直す
	lost bool
}

// askPage は link のページの題名と画像の有無を調べる。わかったら pagesAt が変わる。
func (a *App) askPage(lib, link string) {
	if a.pages[link] != nil || a.pagesAsked[link] {
		return
	}
	a.pagesAsked[link] = true
	go func() {
		var page core.Page
		err := a.call("links.page", map[string]any{"library": lib, "url": link}, &page)
		a.post(func() {
			delete(a.pagesAsked, link)
			p := &pageInfo{title: page.Title, picture: page.Image != "", lost: err != nil}
			if p.title == "" {
				p.title = siteOf(link)
			}
			a.pages[link] = p
			a.pagesAt.Set(a.pagesAt.Peek() + 1)
		})
	}()
}

func (a *App) forgetLost() {
	maps.DeleteFunc(a.pages, func(_ string, p *pageInfo) bool { return p.lost })
}

func siteOf(link string) string {
	if u, err := url.Parse(link); err == nil && u.Host != "" {
		return u.Host
	}
	return link
}

// page はページのカード。it はリンクの項目で、名前とサムネイルを項目から取る。なければ dest のページのもの。
func (h *noteHost) page(it *Item, dest string) {
	a := h.a
	info := func() pageInfo {
		a.pagesAt.Get()
		if p := a.pages[dest]; p != nil {
			return *p
		}
		return pageInfo{title: siteOf(dest)}
	}
	title, link, src := func() string { return info().title }, func() string { return dest }, func() string {
		if info().picture {
			return pageSrc + h.lib + "/" + dest
		}
		return ""
	}
	if it != nil {
		title, link, src = func() string { return it.Data.Get().Name }, func() string { return it.Data.Get().URL }, func() string {
			if d := it.Data.Get(); d.Width != siteIcon || d.Height != siteIcon {
				return a.thumbSource(it, d)
			}
			return ""
		}
	}
	pic, lost := ui.NewSignal[*ui.Bitmap](nil), ui.NewSignal(false)
	ui.Watch(src, func(path, _ string) {
		pic.Set(nil)
		lost.Set(false)
		if path == "" {
			return
		}
		show := func(b *ui.Bitmap) {
			pic.Set(b)
			lost.Set(b == nil)
		}
		if b := a.thumbs.Load(path, noteImageSide, a.post, show); b != nil {
			show(b)
		}
	})
	name := func() {
		ui.Box().Style(s.MaxWidth(s.Percent(100)), s.Padding(4, 8), s.Radius(rMd), s.Background(cPaper),
			s.Shadow(s.BoxShadow{Y: 4, Blur: 16, Color: s.RGBA(0, 0, 0, 0.2)})).Children(func() {
			ui.Text(title).Style(oneLine, s.FontSize(fsControl), s.FontWeight(s.Semibold), s.TextColor(cInk))
		})
	}
	ui.Column().Style(s.Width(s.Fill), s.Radius(rMd), s.Overflow(s.Clip), s.BorderWidth(1), s.BorderColor(cLine), s.Background(cSide)).Children(func() {
		ui.Show(func() bool { return src() != "" && !lost.Get() }, func() {
			ui.Box().Style(s.Width(s.Fill), s.AspectRatio(1.91), s.Background(cCard)).Children(func() {
				ui.DynamicOn(pic.Get, func(b *ui.Bitmap) {
					if b != nil {
						ui.Image(b).Fit(ui.Cover).Style(absFill, picIn)
					}
				})
				ui.Row().Style(s.Position(s.Absolute), s.Left(8), s.Right(8), s.Bottom(8)).Children(name)
			})
		}, func() {
			ui.Row().Style(s.Width(s.Fill), s.Padding(8, 8, 0)).Children(name)
		})
		ui.Text(link).Style(oneLine, s.Width(s.Fill), s.Padding(6, 12, 8), s.FontSize(fsMeta), s.TextColor(cMuted))
	})
}
