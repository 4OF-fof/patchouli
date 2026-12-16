package main

import (
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/4OF-fof/patchouli/sdk/go/core"
)

// undoStep は元に戻す操作。Voile が逆の操作をコアへ送る。
type undoStep struct {
	id  int
	lib string
	run func() error
}

const maxUndo = 50

var undoSeq int

func (a *App) pushUndo(lib string, run func() error) int {
	undoSeq++
	a.undos = append(a.undos, undoStep{id: undoSeq, lib: lib, run: run})
	if len(a.undos) > maxUndo {
		a.undos = a.undos[len(a.undos)-maxUndo:]
	}
	return undoSeq
}

func (a *App) undo() {
	if len(a.undos) > 0 {
		a.undoStep(a.undos[len(a.undos)-1].id)
	}
}

// undoStep は id の操作を元に戻す。トーストの「元に戻す」は、その後に別の操作をしていても自分の操作だけを戻す。
func (a *App) undoStep(id int) {
	i := slices.IndexFunc(a.undos, func(u undoStep) bool { return u.id == id })
	if i < 0 {
		return
	}
	u := a.undos[i]
	a.undos = slices.Delete(a.undos, i, i+1)
	go func() {
		err := u.run()
		a.post(func() {
			if err != nil {
				a.fail("元に戻す操作に失敗しました", err)
				return
			}
			a.ctx.Toast("元に戻しました")
		})
	}()
}

func (a *App) fail(what string, err error) {
	if err == nil || err == core.ErrLost || err == errCanceled {
		return
	}
	a.ctx.Toast(what + "：" + err.Error())
}

func nameOrCount(items []*Item) string {
	if len(items) == 1 {
		return "「" + titleOf(items[0].Data.Peek()) + "」"
	}
	return fmt.Sprintf("%s 件", countText(len(items)))
}

// errCanceled は利用者が確かめのダイアログで取りやめたか、取り込みを中止したこと。
var errCanceled = errors.New("取り消されました")

// confirmed は削除済みに同じ名前があって確かめを求められたとき、利用者に聞いてから purgeTrashed を付けて送り直す。
// 取りやめたら done に errCanceled を渡す。主スレッドから呼ばない。
func (a *App) confirmed(send func(purge bool) error, done func(error)) {
	err := send(false)
	if c, ok := core.ConfirmOf(err); ok && c.Kind == "trashed" {
		a.post(func() {
			a.askPurgeSame(c.Names, func() {
				go func() {
					err := send(true)
					a.post(func() { done(err) })
				}()
			})
			a.dlg.alertCancel = func() { done(errCanceled) }
		})
		return
	}
	a.post(func() { done(err) })
}

func (a *App) deleteItems(items []*Item) {
	items = slices.DeleteFunc(slices.Clone(items), func(it *Item) bool { return it.Trashed })
	if len(items) == 0 {
		return
	}
	lib, ids, label := items[0].Lib, idsOf(items), nameOrCount(items)
	go func() {
		err := a.call("items.delete", map[string]any{"library": lib, "ids": ids}, nil)
		a.post(func() {
			if err != nil {
				a.fail("削除に失敗しました", err)
				return
			}
			restore := func() error {
				return a.call("trash.restore", map[string]any{"library": lib, "ids": ids}, nil)
			}
			id := a.pushUndo(lib, restore)
			a.ctx.ToastAction(label+"を削除しました", "元に戻す", func() { a.undoStep(id) })
		})
	}()
}

func (a *App) restoreItems(items []*Item) {
	if len(items) == 0 {
		return
	}
	lib, ids, label := items[0].Lib, idsOf(items), nameOrCount(items)
	go func() {
		var back []core.Item
		err := a.call("trash.restore", map[string]any{"library": lib, "ids": ids}, &back)
		a.post(func() {
			if err != nil {
				a.fail("元に戻す操作に失敗しました", err)
				return
			}
			again := idsOfData(back)
			folders := slices.DeleteFunc(slices.Clone(items), func(it *Item) bool { return !isFolder(it) })
			a.pushUndo(lib, func() error {
				var errs []error
				if len(again) > 0 {
					errs = append(errs, a.call("items.delete", map[string]any{"library": lib, "ids": again}, nil))
				}
				for _, f := range folders {
					errs = append(errs, a.call("folders.delete", map[string]any{"library": lib, "id": f.ID, "contents": "delete"}, nil))
				}
				return errors.Join(errs...)
			})
			a.ctx.Toast(label + "を元に戻しました")
		})
	}()
}

func idsOfData(items []core.Item) []string {
	out := make([]string, len(items))
	for i, d := range items {
		out[i] = d.ID
	}
	return out
}

// purge は削除済みの項目を完全に削除する。ids が nil なら削除済みのすべて。
func (a *App) purge(lib string, ids []string, label string) {
	go func() {
		p := map[string]any{"library": lib}
		if ids != nil {
			p["ids"] = ids
		}
		err := a.call("trash.purge", p, nil)
		a.post(func() {
			if err != nil {
				a.fail("完全な削除に失敗しました", err)
				return
			}
			a.ctx.Toast(label + "を完全に削除しました")
		})
	}()
}

func (a *App) moveItems(items []*Item, folder string) {
	items = slices.DeleteFunc(slices.Clone(items), func(it *Item) bool { return it.Trashed || it.Data.Peek().Folder == folder })
	if len(items) == 0 {
		return
	}
	lib, label := items[0].Lib, nameOrCount(items)
	before := map[string][]string{}
	for _, it := range items {
		f := it.Data.Peek().Folder
		before[f] = append(before[f], it.ID)
	}
	ids := idsOf(items)
	to := a.folderName(lib, folder)
	go a.confirmed(func(purge bool) error {
		return a.call("items.move", withFolder(map[string]any{"library": lib, "ids": ids, "purgeTrashed": purge}, folder), nil)
	}, func(err error) {
		if err != nil {
			a.fail("移動に失敗しました", err)
			return
		}
		id := a.pushUndo(lib, func() error {
			for f, back := range before {
				if err := a.call("items.move", withFolder(map[string]any{"library": lib, "ids": back, "purgeTrashed": false}, f), nil); err != nil {
					return err
				}
			}
			return nil
		})
		dest := "フォルダなし"
		if to != "" {
			dest = "「" + to + "」"
		}
		a.ctx.ToastAction(label+"を"+dest+"に移動しました", "元に戻す", func() { a.undoStep(id) })
	})
}

func withFolder(p map[string]any, folder string) map[string]any {
	if folder != "" {
		p["folder"] = folder
	}
	return p
}

func (a *App) setTag(items []*Item, tag string, on bool) { a.setTags(items, []string{tag}, on) }

// setTags は items すべてに tags を付けるか外す。元に戻すときは、タグごとに変わった項目だけを戻す。
func (a *App) setTags(items []*Item, tags []string, on bool) {
	// 変わる項目が同じタグは 1 回で送る
	type change struct{ tags, ids []string }
	var todo []change
	var used []string
	for _, tag := range tags {
		tag = strings.TrimSpace(tag)
		if tag == "" {
			continue
		}
		var ids []string
		for _, it := range items {
			if slices.Contains(it.Data.Peek().Tags, tag) != on && !it.Trashed {
				ids = append(ids, it.ID)
			}
		}
		if len(ids) == 0 {
			continue
		}
		used = append(used, tag)
		if i := slices.IndexFunc(todo, func(c change) bool { return slices.Equal(c.ids, ids) }); i >= 0 {
			todo[i].tags = append(todo[i].tags, tag)
		} else {
			todo = append(todo, change{[]string{tag}, ids})
		}
	}
	if len(todo) == 0 {
		return
	}
	lib := items[0].Lib
	key, back := "addTags", "removeTags"
	if !on {
		key, back = back, key
	}
	send := func(key string) error {
		for _, c := range todo {
			if err := a.call("items.update", map[string]any{"library": lib, "ids": c.ids, key: c.tags}, nil); err != nil {
				return err
			}
		}
		return nil
	}
	go func() {
		err := send(key)
		a.post(func() {
			if err != nil {
				a.fail("タグの変更に失敗しました", err)
				return
			}
			if on {
				a.useTags(lib, used)
			}
			a.pushUndo(lib, func() error { return send(back) })
		})
	}()
}

func (a *App) setMemo(it *Item, memo string) {
	if old := it.Data.Peek().Memo; memo != old {
		a.edit(it, map[string]any{"memo": memo}, map[string]any{"memo": old}, "メモの保存に失敗しました")
	}
}

func (a *App) setURL(it *Item, url string) {
	if old := it.Data.Peek().URL; url != old {
		a.edit(it, map[string]any{"url": url}, map[string]any{"url": old}, "URL の保存に失敗しました")
	}
}

// setAlias はノートに別名を付けるか外す。
func (a *App) setAlias(it *Item, alias string, on bool) {
	alias = strings.TrimSpace(alias)
	if alias == "" || slices.Contains(it.Data.Peek().Aliases, alias) == on {
		return
	}
	add, remove := map[string]any{"addAliases": []string{alias}}, map[string]any{"removeAliases": []string{alias}}
	if !on {
		add, remove = remove, add
	}
	a.edit(it, add, remove, "別名の変更に失敗しました")
}

// edit は項目の値を to に変え、元に戻すときは back を送る。
func (a *App) edit(it *Item, to, back map[string]any, failed string) {
	if it.Trashed {
		return
	}
	lib, ids := it.Lib, []string{it.ID}
	for _, p := range []map[string]any{to, back} {
		p["library"], p["ids"] = lib, ids
	}
	go func() {
		err := a.call("items.update", to, nil)
		a.post(func() {
			if err != nil {
				a.fail(failed, err)
				return
			}
			a.pushUndo(lib, func() error { return a.call("items.update", back, nil) })
		})
	}()
}

// renameItems は名前を変える。names は items と同じ順の新しい名前。
func (a *App) renameItems(items []*Item, names []string) {
	type change struct{ id, from, to string }
	var list []change
	for i, it := range items {
		to := strings.TrimSpace(names[i])
		if from := it.Data.Peek().Name; to != "" && to != from && !it.Trashed {
			list = append(list, change{it.ID, from, to})
		}
	}
	if len(list) == 0 {
		return
	}
	lib := items[0].Lib
	go a.confirmed(func(purge bool) error {
		for len(list) > 0 {
			c := list[0]
			if err := a.call("items.rename", map[string]any{"library": lib, "id": c.id, "name": c.to, "purgeTrashed": purge}, nil); err != nil {
				return err
			}
			done := c
			a.post(func() {
				a.pushUndo(lib, func() error {
					return a.call("items.rename", map[string]any{"library": lib, "id": done.id, "name": done.from, "purgeTrashed": false}, nil)
				})
			})
			list = list[1:]
		}
		return nil
	}, func(err error) { a.fail("名前の変更に失敗しました", err) })
}

// createFolder は parent の中にフォルダを作る。同じ名前があればコアが番号を付ける。作れなければ done に空の ID を渡す。
func (a *App) createFolder(lib, parent, name string, done func(id string)) {
	go func() {
		var f core.Folder
		err := a.call("folders.create", withFolder(map[string]any{"library": lib, "name": name}, parent), &f)
		a.post(func() {
			a.fail("フォルダの作成に失敗しました", err)
			if err == nil {
				// 作ったあとに入れた項目は残す
				a.pushUndo(lib, func() error {
					return a.call("folders.delete", map[string]any{"library": lib, "id": f.ID, "contents": "keep"}, nil)
				})
			}
			done(f.ID)
		})
	}()
}

func (a *App) renameFolder(lib, id, name string, done func(ok bool)) {
	old := a.folderName(lib, id)
	rename := func(name string) error {
		return a.call("folders.rename", map[string]any{"library": lib, "id": id, "name": name}, nil)
	}
	go func() {
		err := rename(name)
		a.post(func() {
			a.fail("フォルダの名前の変更に失敗しました", err)
			if err == nil {
				a.pushUndo(lib, func() error { return rename(old) })
			}
			done(err == nil)
		})
	}()
}

func importingFiles(n int) string {
	return fmt.Sprintf("%s 件のファイルを取り込んでいます", countText(n))
}

// importPaths はファイルとフォルダを取り込む。判定と取り込みはコアが行い、終わったら取り込んだ項目を選ぶ。
func (a *App) importPaths(lib, folder string, paths []string) {
	if len(paths) == 0 || lib == "" {
		return
	}
	a.busy.Set(importingFiles(len(paths)))
	go a.confirmed(func(purge bool) error {
		var r core.Imported
		err := a.call("items.import", withFolder(map[string]any{"library": lib, "paths": paths, "purgeTrashed": purge}, folder), &r)
		if err == nil {
			a.post(func() { a.imported(lib, r) })
		}
		return err
	}, func(err error) {
		a.busy.Set("")
		a.fail("取り込みに失敗しました", err)
	})
}

func (a *App) imported(lib string, r core.Imported) {
	if r.Canceled {
		a.ctx.Toast("取り込みを中止しました")
		return
	}
	ids := idsOfData(r.Items)
	if len(ids) > 0 {
		a.pushUndo(lib, func() error {
			return a.call("items.delete", map[string]any{"library": lib, "ids": ids}, nil)
		})
		if a.where.Peek().Lib == lib {
			a.setPicks(ids, ids[0])
		}
	}
	msg := fmt.Sprintf("%s 件を取り込みました", countText(len(ids)))
	if len(ids) == 0 {
		msg = "取り込んだ項目はありません"
	}
	if n := len(r.Failed); n > 0 {
		msg += fmt.Sprintf("（%d 件は読み込みに失敗しました）", n)
	}
	a.ctx.Toast(msg)
}
