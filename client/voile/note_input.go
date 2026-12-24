package main

import (
	"encoding/base64"
	"slices"
	"strings"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"

	"github.com/4OF-fof/patchouli/sdk/go/core"
)

var labelEscaper = strings.NewReplacer(`\`, `\\`, `[`, `\[`, `]`, `\]`)

// noteRef は項目へのリンクか埋め込みの書き方。
func noteRef(d core.Item, embed bool) string {
	mark := ""
	if embed {
		mark = "!"
	}
	return mark + "[" + labelEscaper.Replace(d.Name) + "](" + noteScheme + d.ID + ")"
}

// pasteFiles はクリップボードに文字がなく、ファイルか画像があるときに取り込んで入れる。
func (e *noteEditor) pasteFiles() bool {
	if text, err := mygo.Clipboard.ReadFormat(transfer.Text); err == nil && len(text) > 0 {
		return false
	}
	if paths, err := mygo.Clipboard.ReadFiles(); err == nil && len(paths) > 0 {
		e.importFiles(paths)
		return true
	}
	png, err := mygo.Clipboard.ReadFormat(transfer.PNG)
	if err != nil || len(png) == 0 {
		return false
	}
	params := map[string]any{"name": clipboardName(), "data": base64.StdEncoding.EncodeToString(png)}
	e.importItems("クリップボードの画像を取り込んでいます", func(p map[string]any) ([]core.Item, error) {
		p["name"], p["data"] = params["name"], params["data"]
		var it core.Item
		err := e.a.call("items.importData", p, &it)
		return []core.Item{it}, err
	})
	return true
}

// importFiles は paths を取り込んで入れる。ライブラリにあるファイルは取り込み直さず、その項目を入れる。
func (e *noteEditor) importFiles(paths []string) {
	var own []*Item
	if l := e.a.lib(e.d.lib); l != nil {
		for _, it := range l.items {
			if slices.Contains(paths, it.Data.Peek().FilePath) {
				own = append(own, it)
			}
		}
	}
	slices.SortFunc(own, func(a, b *Item) int {
		return slices.Index(paths, a.Data.Peek().FilePath) - slices.Index(paths, b.Data.Peek().FilePath)
	})
	if len(own) == len(paths) {
		e.insertItems(own)
		return
	}
	rest := slices.DeleteFunc(slices.Clone(paths), func(p string) bool {
		return slices.ContainsFunc(own, func(it *Item) bool { return it.Data.Peek().FilePath == p })
	})
	e.importItems(importingFiles(len(rest)), func(p map[string]any) ([]core.Item, error) {
		p["paths"] = rest
		var r core.Imported
		err := e.a.call("items.import", p, &r)
		if err == nil && r.Canceled {
			return nil, errCanceled
		}
		for _, it := range own {
			r.Items = append(r.Items, it.Data.Peek())
		}
		return r.Items, err
	})
}

// insertItems はライブラリにある項目をカーソルの位置に入れる。
func (e *noteEditor) insertItems(items []*Item) {
	var got []core.Item
	for _, it := range items {
		if it.Lib == e.d.lib && it.ID != e.d.id && !it.Trashed {
			got = append(got, it.Data.Peek())
		}
	}
	e.insertRefs(got)
}

// insertRefs は画像・動画・音声を埋め込み、ほかをリンクとして入れる。
func (e *noteEditor) insertRefs(items []core.Item) {
	if len(items) == 0 || e.d.closing {
		return
	}
	refs := make([]string, len(items))
	for i, d := range items {
		k := kindOf(d)
		refs[i] = noteRef(d, k == KindImage || k == KindVideo || k == KindAudio)
	}
	e.State().Insert(strings.Join(refs, " "))
	e.Focus()
}

// importItems はノートと同じフォルダに取り込み、カーソルの位置に入れる。
func (e *noteEditor) importItems(busy string, send func(params map[string]any) ([]core.Item, error)) {
	a, d := e.a, e.d
	it := d.item(d.id)
	if it == nil {
		return
	}
	folder := it.Data.Peek().Folder
	a.busy.Set(busy)
	var got []core.Item
	go a.confirmed(func(purge bool) (err error) {
		got, err = send(withFolder(map[string]any{"library": d.lib, "purgeTrashed": purge}, folder))
		return err
	}, func(err error) {
		a.busy.Set("")
		if err != nil {
			a.fail("取り込みに失敗しました", err)
			return
		}
		if len(got) == 0 {
			e.vs.ctx.Toast("取り込んだ項目はありません")
			return
		}
		a.applyChanged(d.lib, core.Changed{Items: got})
		e.insertRefs(got)
	})
}

// acceptFiles は page にドロップしたファイルを、ポインターの位置に取り込む。
func (e *noteEditor) acceptFiles(page ui.Element) {
	mark := func(off int) {
		e.dropAt = off
		e.RepaintOver()
	}
	// ドロップの前に、ドラッグが外れた知らせが来る
	last := 0
	page.OnFileDragOver(func(on bool) {
		if !on {
			mark(-1)
		}
	}).OnFileDragMove(func(at ui.Point) {
		if !e.State().ReadOnly {
			last = e.OffsetIn(at)
			mark(last)
		}
	}).OnFileDrop(func(files []string) {
		mark(-1)
		if e.State().ReadOnly || len(files) == 0 {
			return
		}
		at := min(last, e.d.buf.Len())
		e.State().Select(at, at)
		if items := e.a.dragging; items != nil {
			e.insertItems(items)
			return
		}
		e.importFiles(files)
	}).OnDataDrop(transfer.DropOptions{Formats: []transfer.Format{itemsFormat}}, func(d transfer.Drop) {
		// ノートだけのドラッグにはファイルがない。落とした位置は届かないので、カーソルの位置に入れる
		if !e.State().ReadOnly {
			e.insertItems(e.a.droppedItems(d))
		}
	})
}

// createNote は見ている場所に空のノートを作り、ビューアで開いて書き始める。
func (a *App) createNote() {
	lib, folder := a.importPlace()
	if lib == "" || a.where.Peek().Kind == PlaceTrash || a.phase.Peek() != PhaseReady {
		return
	}
	var it core.Item
	go a.confirmed(func(purge bool) error {
		return a.call("notes.create", withFolder(map[string]any{"library": lib, "purgeTrashed": purge}, folder), &it)
	}, func(err error) {
		if err != nil {
			a.fail("ノートの作成に失敗しました", err)
			return
		}
		a.pushUndo(lib, func() error {
			return a.call("items.delete", map[string]any{"library": lib, "ids": []string{it.ID}}, nil)
		})
		a.applyChanged(lib, core.Changed{Items: []core.Item{it}})
		if a.where.Peek().Lib == lib {
			a.writing = it.ID
			a.openViewer(it.ID)
		}
	})
}

func clipboardName() string {
	return "クリップボード " + time.Now().Format("2006-01-02 15-04-05") + ".png"
}
