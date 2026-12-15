package main

import (
	"encoding/base64"
	"maps"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"
)

// コアがサムネイルとして読める画像の形式
var thumbExts = []string{"png", "jpg", "jpeg", "webp", "gif", "bmp", "ico"}

func (a *App) thumbMenu(it *Item) func(m *ui.Menu) {
	return func(m *ui.Menu) {
		m.Item("ファイルから選択…").OnClick(func() { a.pickThumb(it) })
		m.Item("クリップボードから貼り付け").OnClick(func() { a.pasteThumb(it) })
		if it.Data.Peek().CustomThumb != nil {
			m.Item("標準に戻す").OnClick(func() { a.setThumb(it, nil) })
		}
	}
}

func (a *App) pickThumb(it *Item) {
	go func() {
		paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{
			Parent: mainWindow, Title: "サムネイルにする画像を選択",
			Filters: []mygo.FileFilter{{Name: "画像", Extensions: thumbExts}},
		})
		if err != nil || len(paths) == 0 {
			return
		}
		a.post(func() { a.setThumb(it, map[string]any{"path": paths[0]}) })
	}()
}

func (a *App) pasteThumb(it *Item) {
	png, err := mygo.Clipboard.ReadFormat(transfer.PNG)
	if err != nil || len(png) == 0 {
		a.ctx.Toast("クリップボードに画像がありません")
		return
	}
	a.setThumb(it, map[string]any{"data": base64.StdEncoding.EncodeToString(png)})
}

// setThumb は image を項目のサムネイルにする。nil なら素材から作ったものに戻す。
func (a *App) setThumb(it *Item, image map[string]any) {
	p := map[string]any{"library": it.Lib, "id": it.ID, "jacket": a.thumbAsJacket.Peek()}
	maps.Copy(p, image)
	go func() {
		var applied string
		err := a.call("thumbs.custom", p, &applied)
		a.post(func() {
			if err != nil {
				a.fail("サムネイルの変更に失敗しました", err)
				return
			}
			switch {
			case image == nil:
				a.ctx.Toast("サムネイルを標準に戻しました")
			case applied == "jacket":
				a.ctx.Toast("ジャケットを変更しました")
			default:
				a.ctx.Toast("サムネイルを変更しました")
			}
		})
	}()
}
