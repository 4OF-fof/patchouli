package main

import (
	"errors"
	"strings"

	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown"
	"github.com/egoist/mygo/ui/markdown/parser"

	s "github.com/egoist/mygo/style"
)

// noteScheme はノートの中の項目へのリンクと埋め込み（[名前](patchouli:ID)、![名前](patchouli:ID?大きさ)）のスキーム。
const noteScheme = "patchouli:"

// noteTarget は dest が指す項目の ID。項目へのリンクでなければ ok は false。
func noteTarget(dest string) (id string, ok bool) {
	rest, ok := strings.CutPrefix(dest, noteScheme)
	id, _, _ = strings.Cut(rest, "?")
	return id, ok && id != ""
}

// noteImageSide はノートに埋め込んだ画像を読む大きさ。いちばん広い 1200 を拡大率 2 の画面で出しても足りる。
const noteImageSide = 2 * noteWide

// openNoteLink はノートのリンクを開く。項目は同じビューアで、ほかは既定のブラウザで開き、見出しへのリンクは anchor で送る。
func (a *App) openNoteLink(dest string, vs *viewerState, anchor func(name string)) {
	switch id, ok := noteTarget(dest); {
	case ok && a.item(id) != nil:
		vs.open(id)
	case ok:
		vs.ctx.Toast("リンク先の項目が見つかりません")
	case strings.HasPrefix(dest, "#"):
		anchor(dest[1:])
	case canOpen(dest):
		lib := a.where.Peek().Lib
		if vs.current != nil {
			if it := vs.current(); it != nil {
				lib = it.Lib
			}
		}
		a.openURL(vs.ctx, lib, dest)
	case ui.SafeToOpen(dest):
		vs.ctx.OpenURL(dest)
	}
}

// noteBody は読むだけのノートの本文。
func (a *App) noteBody(it *Item, body *ui.Signal[string], vs *viewerState) *markdown.ViewElement {
	var view *markdown.ViewElement
	open := func(dest string) {
		a.openNoteLink(dest, vs, func(anchor string) { view.ScrollToAnchor(anchor) })
	}
	h := a.newNoteHost(it.Lib, vs, a.item, open)
	view = a.noteMarkdown(body, open, h.block)
	h.sounds()
	return view
}

// noteMarkdown は Markdown を読んだときの形で出す。リンクをクリックすると open を呼び、block が true を返した段落は block の描いたものにする。
func (a *App) noteMarkdown(body *ui.Signal[string], open func(dest string), block func(d *parser.Document, i int) bool) *markdown.ViewElement {
	return markdown.View(func() string { return a.noteShown(body.Get()) }, &markdown.Options{
		Extensions: parser.Default | noteSyntax,
		OnLink: func(dest string) bool {
			open(dest)
			return true
		},
		Block:      block,
		InlineMath: a.inlineMath,
		Math:       func(tex string) { a.figure(figureMath, func() string { return strings.TrimSpace(tex) }, false) },
		CodeBlock: func(b *markdown.CodeBlockView) {
			if kind := figureOf(b.Language); kind != figureNone {
				a.figure(kind, func() string { return strings.TrimSpace(b.Code()) }, false)
			} else {
				markdown.DefaultCodeBlock(b)
			}
		},
		Preview: func(dest string) func(ui.Element) {
			id, ok := noteTarget(dest)
			if !ok {
				return nil
			}
			name := "リンク切れ"
			if it := a.item(id); it != nil {
				name = titleOf(it.Data.Peek())
			}
			return func(ui.Element) { ui.Text(name) }
		},
		LinkColor: func(dest string) (s.Color, bool) {
			id, ok := noteTarget(dest)
			return cMuted, ok && a.item(id) == nil
		},
		LoadImage: a.noteImage,
	})
}

// noteImage は埋め込んだ項目の画像。画像のファイルは元のファイル、ほかの項目はサムネイルを読む。主スレッドの外から呼ばれる。
func (a *App) noteImage(dest string) (ui.ImageSource, error) {
	id, ok := noteTarget(dest)
	if !ok {
		if !strings.HasPrefix(dest, "http://") && !strings.HasPrefix(dest, "https://") {
			return nil, errors.New("画像を読み込めません")
		}
		data, err := a.readSource(dest)
		if err != nil {
			return nil, err
		}
		return ui.DecodeImage(data)
	}
	found := make(chan picSource, 1)
	a.post(func() {
		var src picSource
		if it := a.item(id); it != nil {
			src = a.pictureOf(it, it.Data.Peek())
		}
		found <- src
	})
	src := <-found
	if src.full == "" {
		return nil, errors.New("画像がありません")
	}
	data, err := a.readSource(src.full)
	if err != nil && src.rough != "" {
		data, err = a.readSource(src.rough)
	}
	if err != nil {
		return nil, err
	}
	if b, err := ui.DecodeBitmapScaled(data, noteImageSide); err == nil {
		return b, nil
	}
	return ui.DecodeImage(data)
}
