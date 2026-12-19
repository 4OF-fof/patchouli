package main

import (
	"os/exec"
	"runtime"
	"strings"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"
)

// itemMenu は項目の上の右クリックのメニュー。複数を選んでいれば、まとめて行えるものだけを出す。
func (a *App) itemMenu(m *ui.Menu) {
	items := a.targets()
	if len(items) == 0 {
		return
	}
	if items[0].Trashed {
		a.trashMenu(m, items)
		return
	}
	if a.where.Peek().Kind == PlaceClassify {
		a.destMenu(m)
		return
	}
	if len(items) > 1 {
		m.Item(countText(len(items)) + " 件").Disabled(true)
		m.Separator()
		a.trayMenu(m, items)
		m.Item("タグを編集…").Shortcut(0, ui.KeyT).OnClick(func() { a.openTagsHere(items) })
		m.Item("フォルダへ移動…").Shortcut(0, ui.KeyM).OnClick(func() { a.openMove(items) })
		m.Item("名前をまとめて変更…").Shortcut(0, ui.KeyF2).OnClick(func() { a.openRename(items) })
		m.Separator()
		m.Item("コピー").Shortcut(ui.Cmd, ui.KeyC).Disabled(len(a.filePaths(items)) == 0).OnClick(func() { a.copyFiles(items) })
		m.Item("エクスポート…").OnClick(func() { a.exportItems(items) })
		m.Separator()
		m.Item(countText(len(items))+" 件を削除").Shortcut(0, ui.KeyDelete).Danger().OnClick(func() { a.deleteItems(items) })
		return
	}
	it := items[0]
	path := it.Data.Peek().FilePath
	m.Item("開く").Shortcut(0, ui.KeySpace).OnClick(func() { a.openViewer(it.ID) })
	m.Item("新しいウィンドウで開く").Shortcut(ui.Shift, ui.KeyEnter).OnClick(func() { a.openWindow(it) })
	m.Submenu("ほかのアプリで開く", func(m *ui.Menu) {
		m.Item("既定のアプリ").Shortcut(ui.Cmd, ui.KeyEnter).Disabled(path == "").OnClick(func() { openDefault(path) })
		if runtime.GOOS == "windows" {
			m.Separator()
			m.Item("アプリを選択…").Disabled(path == "").OnClick(func() { openWith(path) })
		}
	})
	m.Item("ファイルの場所を開く").Disabled(path == "").OnClick(func() { mygo.Shell.ShowItemInFolder(path) })
	m.Separator()
	a.trayMenu(m, items)
	m.Item("タグを編集…").Shortcut(0, ui.KeyT).OnClick(func() { a.openTagsHere(items) })
	m.Item("フォルダへ移動…").Shortcut(0, ui.KeyM).OnClick(func() { a.openMove(items) })
	m.Item("名前を変更").Shortcut(0, ui.KeyF2).OnClick(func() { a.openRename(items) })
	if !it.Data.Peek().Note {
		m.Submenu("サムネイルを変更", a.thumbMenu(it))
	}
	m.Separator()
	m.Item("コピー").Shortcut(ui.Cmd, ui.KeyC).Disabled(path == "").OnClick(func() { a.copyFiles(items) })
	m.Item("ファイルのパスをコピー").Disabled(path == "").OnClick(func() { mygo.Clipboard.WriteText(path) })
	m.Item("エクスポート…").OnClick(func() { a.exportItems(items) })
	m.Separator()
	m.Item("削除").Shortcut(0, ui.KeyDelete).Danger().OnClick(func() { a.deleteItems(items) })
}

func (a *App) trashMenu(m *ui.Menu, items []*Item) {
	label := "元に戻す"
	if len(items) > 1 {
		label = countText(len(items)) + " 件を元に戻す"
	}
	m.Item(label).OnClick(func() { a.restoreItems(items) })
	m.Separator()
	m.Item("完全に削除…").Shortcut(0, ui.KeyDelete).Danger().OnClick(func() { a.askPurge(items[0].Lib, items) })
}

// blankMenu は一覧の何もないところの右クリックのメニュー。
func (a *App) blankMenu(m *ui.Menu) {
	w := a.where.Peek()
	if w.Kind == PlaceTrash {
		m.Item("すべて完全に削除…").Danger().Disabled(a.query.Peek() != "" || len(a.order.Peek()) == 0).OnClick(func() { a.askPurge(w.Lib, nil) })
		return
	}
	if w.Kind == PlaceClassify {
		m.Item("すべて選択").Shortcut(ui.Cmd, ui.KeyA).Disabled(len(a.order.Peek()) == 0).OnClick(a.pickAll)
		return
	}
	m.Item("新しいノートを作成").Shortcut(ui.Cmd, ui.KeyN).OnClick(a.createNote)
	m.Item("新しいフォルダを作成…").Shortcut(ui.Cmd|ui.Shift, ui.KeyN).OnClick(a.newFolderHere)
	m.Item("取り込む…").Shortcut(ui.Cmd, ui.KeyO).OnClick(a.pickImport)
	m.Item("貼り付け").Shortcut(ui.Cmd, ui.KeyV).OnClick(a.paste)
	m.Separator()
	if a.query.Peek() == "" {
		m.Submenu("並び順", a.sortMenu)
		m.Separator()
	}
	m.Item("すべて選択").Shortcut(ui.Cmd, ui.KeyA).Disabled(len(a.order.Peek()) == 0).OnClick(a.pickAll)
}

func (a *App) filePaths(items []*Item) []string {
	var out []string
	for _, it := range items {
		if p := it.Data.Peek().FilePath; p != "" && !it.Trashed {
			out = append(out, p)
		}
	}
	return out
}

func (a *App) copyFiles(items []*Item) {
	if paths := a.filePaths(items); len(paths) > 0 {
		if err := mygo.Clipboard.WriteFiles(paths...); err != nil {
			a.fail("コピーに失敗しました", err)
		}
	}
}

// importPlace は取り込み先。フォルダを見ていればそのフォルダ、ほかはフォルダなし。
func (a *App) importPlace() (lib, folder string) {
	w := a.where.Peek()
	if w.Kind == PlaceFolder {
		return w.Lib, w.ID
	}
	return w.Lib, ""
}

func (a *App) pickImport() {
	lib, folder := a.importPlace()
	if lib == "" || a.where.Peek().Kind == PlaceTrash {
		return
	}
	go func() {
		paths, err := mygo.Dialog.Open(mygo.OpenDialogOptions{Parent: mainWindow, Title: "取り込むファイルを選択", Multiple: true})
		if err != nil || len(paths) == 0 {
			return
		}
		a.post(func() { a.importPaths(lib, folder, paths) })
	}()
}

func openDefault(path string) {
	if path != "" {
		_ = mygo.Shell.OpenPath(path)
	}
}

func openWith(path string) {
	if path == "" || strings.ContainsAny(path, "\"\r\n") {
		return
	}
	_ = exec.Command("rundll32.exe", "shell32.dll,OpenAs_RunDLL", path).Start()
}
