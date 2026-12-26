package main

import (
	"encoding/json"
	"slices"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"
)

var (
	dropLayer = s.Of(s.Padding(12), s.Gap(10), s.Background(cOverlay))
	dropZone  = s.Of(center, s.Gap(8), s.Radius(rLg), s.BorderWidth(2), s.BorderColor(cLineStrong), s.FontSize(fsBody),
		s.FontWeight(s.Medium), s.TextColor(cInk2), s.Background(cPaper),
		ui.Animate(&ui.Transition{Animation: moveLift, Colors: true}))
	dropZoneOn = s.Of(s.BorderColor(cAccent), s.Background(cAccentSoft), s.TextColor(cAccentInk))
)

type dropZoneKind int

const (
	zoneNone dropZoneKind = iota
	zoneHere
	zoneLoose
)

// dropArea は一覧の上にファイルをドラッグしたときの重ね。フォルダを見ていれば、そのフォルダへの追加とフォルダなしでの取り込みに分ける。
func (a *App) dropArea(el ui.Element) {
	over := ui.NewSignal(false)
	zone := ui.NewSignal(zoneNone)
	accepts := func() bool {
		w := a.where.Peek()
		return w.Lib != "" && w.Kind != PlaceTrash && w.Kind != PlaceClassify && a.phase.Peek() == PhaseReady && a.dragging == nil
	}
	var last ui.Point
	aim := func(at ui.Point) {
		last = at
		z := zoneHere
		if b := el.Bounds(); a.where.Peek().Kind == PlaceFolder && at.Y > b.Y+b.H-max(b.H*0.28, 96) {
			z = zoneLoose
		}
		zone.Set(z)
		a.dropInto.Set(a.folderNear(at))
	}
	el.OnFileDragOver(func(on bool) {
		if !on {
			over.Set(false)
			a.dropInto.Set("")
		}
	}).
		OnFileDragMove(func(at ui.Point) {
			if accepts() {
				aim(at)
				over.Set(true)
			}
		}).
		OnFileDrop(func(files []string) {
			if !accepts() {
				return
			}
			// 端で送られているあいだは位置の知らせが来ないので、落としたときのカードの並びで決め直す
			aim(last)
			lib, folder := a.importPlace()
			if into := a.dropInto.Peek(); into != "" {
				folder = into
			} else if zone.Peek() == zoneLoose {
				folder = ""
			}
			a.dropInto.Set("")
			a.importPaths(lib, folder, files)
		})
	ui.Show(func() bool { return over.Get() && a.dropInto.Get() == "" }, func() {
		ui.Column().Style(a.paneOver(), dropLayer).IgnoreInput(true).Children(func() {
			w := a.where.Peek()
			if w.Kind == PlaceFolder {
				ui.Column().Style(dropZone, s.Grow(1), s.When(func() bool { return zone.Get() == zoneHere }, dropZoneOn)).Children(func() {
					ui.Icon(icFolder).Style(s.FontSize(28), s.TextColor(cFolder))
					ui.Text("「" + a.folderName(w.Lib, w.ID) + "」に追加")
				})
				ui.Column().Style(dropZone, s.Height(96), s.When(func() bool { return zone.Get() == zoneLoose }, dropZoneOn)).Children(func() {
					ui.Text("フォルダなしで取り込む").Style(s.FontSize(fsControl))
				})
				return
			}
			ui.Column().Style(dropZone, s.Grow(1), dropZoneOn).Children(func() {
				ui.Icon(icImport).Style(s.FontSize(28))
				name := ""
				if l := a.lib(w.Lib); l != nil {
					name = l.Info.Peek().Name
				}
				ui.Text("「" + name + "」に取り込む")
			})
		})
	})
}

// folderNear は at（ウィンドウの座標）にあるフォルダのカード。カードの間の隙間は、近いほうのカードに含める。
func (a *App) folderNear(at ui.Point) string {
	for id, el := range a.folderEls {
		if !el.Valid() {
			continue
		}
		b := el.Bounds()
		if at.X >= b.X-cardGapX/2 && at.X <= b.X+b.W+cardGapX/2 && at.Y >= b.Y-cardGapY/2 && at.Y <= b.Y+b.H+cardGapY/2 {
			return id
		}
	}
	return ""
}

// folderDrag はドラッグしているフォルダ。
type folderDrag struct {
	lib *Lib
	f   Folder
}

// dragFolder は el をつかんで id のフォルダを動かせるようにする。
func dragFolder(el ui.Element, l *Lib, id string) {
	// 指につく写しも薄くなり、下にあるドロップ先が透けて見える
	held := ui.NewSignal(false)
	el.Style(s.When(held, s.Opacity(0.5))).OnDragging(held.Set).DragFrom(func() any {
		if f, ok := byFolderID(l.Folders.Peek())[id]; ok {
			return folderDrag{l, f}
		}
		return nil
	})
}

// fits は to のフォルダ（空ならライブラリの直下）へ移せるか。今の場所と、自分とその中へは移せない。
func (d folderDrag) fits(lib, to string) bool {
	if d.lib.ID != lib || to == d.f.Parent {
		return false
	}
	folders := byFolderID(d.lib.Folders.Peek())
	for id := to; id != ""; id = folders[id].Parent {
		if id == d.f.ID {
			return false
		}
	}
	return true
}

// folderDrop は folder（空ならライブラリの直下）を表す部品で、フォルダとカードとファイルのドロップを受ける。
func (a *App) folderDrop(el ui.Element, lib, folder string, over *ui.Signal[bool]) {
	// 一覧のカードは、ほかの場所にあるものを含むときだけ受ける
	takes := func() bool {
		return a.dragging == nil || slices.ContainsFunc(a.dragging, func(it *Item) bool { return it.Data.Peek().Folder != folder })
	}
	el.OnDragOver(func(d folderDrag, on bool) { over.Set(on && d.fits(lib, folder)) }).
		OnDrop(func(d folderDrag, _ ui.Point) {
			over.Set(false)
			if d.fits(lib, folder) {
				a.moveFolder(d.lib, d.f, folder)
			}
		})
	el.OnFileDragOver(func(on bool) { over.Set(on && takes()) }).
		OnFileDrop(func(files []string) {
			over.Set(false)
			if a.dragging != nil {
				a.dropItems(a.dragging, lib, folder)
				return
			}
			a.importPaths(lib, folder, files)
		}).
		OnDataDragOver(func(_ transfer.Offer, on bool) { over.Set(on && takes()) }).
		OnDataDrop(transfer.DropOptions{Formats: []transfer.Format{itemsFormat}}, func(d transfer.Drop) {
			over.Set(false)
			a.dropItems(a.droppedItems(d), lib, folder)
		})
}

// droppedItems はドロップされたカードの項目。
func (a *App) droppedItems(d transfer.Drop) []*Item {
	b, err := d.Data.Read(itemsFormat)
	var di dragItems
	if err != nil || json.Unmarshal(b, &di) != nil {
		return nil
	}
	var items []*Item
	for _, e := range di.Items {
		if it := a.item(e.ID); it != nil && it.Lib == e.Library {
			items = append(items, it)
		}
	}
	return items
}

func (a *App) dropItems(items []*Item, lib, folder string) {
	a.dragging = nil
	if len(items) == 0 || items[0].Lib != lib || a.classifyDrop(items, lib, folder) {
		return
	}
	a.moveItems(items, folder)
}
