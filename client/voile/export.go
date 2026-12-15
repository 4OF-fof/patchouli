package main

import (
	"path/filepath"

	"github.com/egoist/mygo"
)

// exportItems は保存先を選んでもらい、項目を書き出す。秘匿ライブラリでは、平文になることを先に確かめる。
func (a *App) exportItems(items []*Item) {
	items = liveItems(items)
	if len(items) == 0 {
		return
	}
	l := a.lib(items[0].Lib)
	if l == nil {
		return
	}
	pick := func() { go a.pickExport(l.ID, idsOf(items), exportName(items)) }
	if !l.Info.Peek().Secret {
		pick()
		return
	}
	a.alert(nameOrCount(items)+"をエクスポートしますか？", "秘匿ライブラリの項目を復号して書き出します。書き出したファイルは暗号化されません。", "エクスポート", pick)
}

// exportName は保存先のダイアログに初めに入れておく名前。2 件以上は 1 件目の名前の ZIP にする。
func exportName(items []*Item) string {
	d := items[0].Data.Peek()
	switch {
	case len(items) > 1:
		return d.Name + ".zip"
	case d.Note:
		return d.Name + ".md"
	}
	return titleOf(d)
}

func (a *App) pickExport(lib string, ids []string, name string) {
	opts := mygo.SaveDialogOptions{Parent: mainWindow, Title: "エクスポート先を選択", DefaultPath: name}
	if len(ids) > 1 {
		opts.Filters = []mygo.FileFilter{{Name: "ZIP", Extensions: []string{"zip"}}}
	}
	to, err := mygo.Dialog.Save(opts)
	if err != nil || to == "" {
		return
	}
	a.post(func() { a.exportTo(lib, ids, to) })
}

func (a *App) exportTo(lib string, ids []string, to string) {
	busy := countText(len(ids)) + " 件をエクスポートしています"
	a.busy.Set(busy)
	go func() {
		err := a.call("items.export", map[string]any{"library": lib, "ids": ids, "to": to}, nil)
		a.post(func() {
			if a.busy.Peek() == busy {
				a.busy.Set("")
			}
			if err != nil {
				a.fail("エクスポートに失敗しました", err)
				return
			}
			a.ctx.ToastAction("「"+filepath.Base(to)+"」をエクスポートしました", "ファイルの場所を開く", func() { mygo.Shell.ShowItemInFolder(to) })
		})
	}()
}
