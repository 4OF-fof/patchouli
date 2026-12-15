package main

import (
	"encoding/json"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/transfer"
	"github.com/egoist/mygo/ui"
)

var (
	dropLayer = s.Of(absFill, s.Padding(12), s.Gap(10), s.Background(cOverlay),
		ui.Animate(&ui.Transition{Animation: fadeQuick, Opacity: true}), s.Enter(s.Opacity(0)), s.Exit(s.Opacity(0)))
	dropZone = s.Of(center, s.Gap(8), s.Radius(rLg), s.BorderWidth(2), s.BorderColor(cLineStrong), s.FontSize(fsBody),
		s.FontWeight(s.Medium), s.TextColor(cInk2), s.Background(cPaper),
		ui.Animate(&ui.Transition{Animation: springLift, Colors: true}))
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
		return w.Lib != "" && w.Kind != PlaceTrash && a.phase.Peek() == PhaseReady && a.dragging == nil
	}
	pick := func(at ui.Point) {
		if a.where.Peek().Kind != PlaceFolder {
			zone.Set(zoneHere)
			return
		}
		b := el.Bounds()
		if at.Y > b.Y+b.H-max(b.H*0.28, 96) {
			zone.Set(zoneLoose)
		} else {
			zone.Set(zoneHere)
		}
	}
	el.OnFileDragOver(func(on bool) { over.Set(on && accepts()) }).
		OnFileDragMove(pick).
		OnFileDrop(func(files []string) {
			z := zone.Peek()
			over.Set(false)
			if !accepts() {
				return
			}
			lib, folder := a.importPlace()
			if z == zoneLoose {
				folder = ""
			}
			a.importPaths(lib, folder, files)
		})
	ui.Show(over, func() {
		ui.Column().Style(dropLayer).PassThrough(true).Children(func() {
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

// folderDrop はピン留めのフォルダの行とフォルダのカードで、カードとファイルのドロップを受ける。
func (a *App) folderDrop(el ui.Element, lib, folder string, over *ui.Signal[bool]) {
	el.OnFileDragOver(func(on bool) { over.Set(on) }).
		OnFileDrop(func(files []string) {
			over.Set(false)
			if a.dragging != nil {
				a.dropItems(a.dragging, lib, folder)
				return
			}
			a.importPaths(lib, folder, files)
		}).
		OnDataDragOver(func(_ transfer.Offer, on bool) { over.Set(on) }).
		OnDataDrop(transfer.DropOptions{Formats: []transfer.Format{itemsFormat}}, func(d transfer.Drop) {
			over.Set(false)
			b, err := d.Data.Read(itemsFormat)
			var di dragItems
			if err != nil || json.Unmarshal(b, &di) != nil {
				return
			}
			var items []*Item
			for _, e := range di.Items {
				if it := a.item(e.ID); it != nil && it.Lib == e.Library {
					items = append(items, it)
				}
			}
			a.dropItems(items, lib, folder)
		})
}

func (a *App) dropItems(items []*Item, lib, folder string) {
	a.dragging = nil
	if len(items) == 0 || items[0].Lib != lib {
		return
	}
	a.moveItems(items, folder)
}
