package main

import (
	"strconv"
	"strings"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// embedMaxH は埋め込んだ画像のふだんの高さの上限。幅は本文の幅まで。
const embedMaxH = 520

// embedScale はリンク先の ?w=50% の割合。なければ 1。
func embedScale(dest string) float32 {
	_, query, _ := strings.Cut(dest, "?")
	v, ok := strings.CutPrefix(query, "w=")
	if n, err := strconv.Atoi(strings.TrimSuffix(v, "%")); ok && err == nil && n > 0 {
		return float32(n) / 100
	}
	return 1
}

// embedSource は埋め込みの画像の読み元。w と h は元の大きさで、わからなければ 0。
func (a *App) embedSource(d *noteDoc, dest string) (src picSource, w, h float32) {
	id, ok := noteTarget(dest)
	if !ok {
		if ui.SafeToOpen(dest) && (strings.HasPrefix(dest, "http://") || strings.HasPrefix(dest, "https://")) {
			return picSource{full: dest}, 0, 0
		}
		return picSource{}, 0, 0
	}
	it := d.item(id)
	if it == nil {
		return picSource{}, 0, 0
	}
	data := it.Data.Get()
	return a.pictureOf(it, data), float32(data.Width), float32(data.Height)
}

// embed はノートに埋め込んだ項目か画像。画像のない項目は名前の札にする。
func (a *App) embed(d *noteDoc, pic notePic) ui.Element {
	scale := embedScale(pic.dest)
	shown := ui.NewSignal[*ui.Bitmap](nil)
	var it *Item
	if id, ok := noteTarget(pic.dest); ok {
		it = d.item(id)
	}
	ui.Watch(func() picSource { src, _, _ := a.embedSource(d, pic.dest); return src }, func(src, _ picSource) {
		done := false
		load := func(path string, full bool) {
			show := func(b *ui.Bitmap) {
				if b != nil && (full || !done) {
					done = full
					shown.Set(b)
				}
			}
			show(a.thumbs.Load(path, noteImageSide, a.post, show))
		}
		load(src.rough, false)
		load(src.full, true)
	})
	size := func() (w, h float32) {
		src, w, h := a.embedSource(d, pic.dest)
		if w == 0 || h == 0 {
			b := shown.Get()
			if b == nil {
				return 0, 0
			}
			w, h = a.thumbs.sizeOf(src.full, b)
		}
		if h > embedMaxH {
			w, h = w*embedMaxH/h, embedMaxH
		}
		return w * scale, h * scale
	}
	box := ui.Box().Style(s.MaxWidth(s.Percent(100)), s.Radius(rMd), s.Overflow(s.Clip), s.Cursor(s.CursorDefault))
	box.Children(func() {
		ui.Show(func() bool { w, _ := size(); return w > 0 }, func() {
			ui.Box().Style(s.MaxWidth(s.Percent(100)), s.Background(cCard), s.Dynamic(func() s.Attr {
				w, h := size()
				return s.Of(s.Width(w), s.AspectRatio(w/max(h, 1)))
			})).Children(func() {
				ui.DynamicOn(shown.Get, func(b *ui.Bitmap) {
					if b != nil {
						ui.Image(b).Fit(ui.Contain).Style(absFill)
					}
				})
				if it != nil {
					a.cellBadge(it)
				}
			})
		}, func() {
			ui.Row().Style(rowC, s.Gap(8), s.Height(34), s.Padding(0, 12), s.Background(cCard), s.FontSize(fsControl), s.TextColor(cInk2)).Children(func() {
				name, icon := pic.alt, icLink
				if _, ok := noteTarget(pic.dest); ok && it == nil {
					name, icon = "リンク切れ", icLost
				} else if it != nil {
					name, icon = titleOf(it.Data.Peek()), kindIcon(kindOf(it.Data.Peek()))
				} else if name == "" {
					name = pic.dest
				}
				ui.Icon(icon).Style(s.FontSize(15), s.TextColor(cMuted))
				ui.Text(name).Style(oneLine, s.MinWidth(0))
			})
		})
	})
	return box
}
