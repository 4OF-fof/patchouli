package main

import (
	"fmt"
	"strings"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

var (
	barShadow = s.BoxShadow{Y: 6, Blur: 24, Color: s.RGBA(0, 0, 0, 0.22)}
	actionBar = s.Of(rowC, s.Height(44), s.Gap(2), s.Padding(0, 6, 0, 14), s.Radius(rLg), s.Background(cCard),
		s.BorderWidth(1), s.BorderColor(cLine), s.Shadow(barShadow), s.FontSize(fsControl), s.TextColor(cInk),
		ui.Animate(&ui.Transition{Animation: springLift, Opacity: true, Pose: true}),
		s.Enter(s.Opacity(0), s.Y(12)), s.Exit(s.Opacity(0), s.Y(8)))
	barButton = s.Of(rowC, s.Height(32), s.Gap(6), s.Padding(0, 10), s.Radius(rMd), pressFace, s.Pressed(s.Scale(0.97)))
	barSep    = s.Of(s.Width(1), s.Height(20), s.Background(cLine), s.Margin(0, 6))
)

// actionBarView は複数を選んでいるときに一覧の下に浮かべる操作の帯。
func (a *App) actionBarView() {
	many := func() bool { return a.pickCount() > 1 && a.viewer.Get() == "" }
	ui.Row().Style(a.paneFill(), s.Top(s.Auto), s.Bottom(16), s.Justify(s.Center)).PassThrough(true).Children(func() {
		ui.Show(many, func() {
			trash := a.where.Peek().Kind == PlaceTrash
			ui.Row().Style(actionBar).Children(func() {
				ui.Text(func() string { return fmt.Sprintf("%s 件を選択", countText(a.pickCount())) }).
					Style(s.FontWeight(s.Medium), s.Padding(0, 8, 0, 0)).ContentTransition(rollText)
				ui.Box().Style(barSep)
				if trash {
					barAction(icUndo, "元に戻す", "", func() { a.restoreItems(a.pickedItems()) })
					barAction(icTrash, "完全に削除…", "Delete", func() {
						if items := a.pickedItems(); len(items) > 0 {
							a.askPurge(items[0].Lib, items)
						}
					}).Style(s.TextColor(cDanger))
				} else {
					barAction(icMove, "フォルダへ移動", "M", func() { a.openMove(a.pickedItems()) })
					a.barTagEl = barAction(icTag, "タグ", "T", a.openTags)
					barAction(icEdit, "名前を変更", "F2", func() { a.openRename(a.pickedItems()) })
					barAction(icTrash, "削除", "Delete", func() { a.deleteItems(a.pickedItems()) }).Style(s.TextColor(cDanger))
				}
				ui.Box().Style(barSep)
				ui.Box().Style(iconButton, s.Width(32), s.Height(32)).Tooltip("選択を解除（Esc）").OnClick(func() { a.pickOne("") }).
					Children(func() { ui.Icon(icClose).Style(s.FontSize(15)) })
			})
		})
	})
}

func barAction(icon *ui.SVG, label, key string, fn func()) ui.Element {
	tip := label
	if key != "" {
		tip += "（" + key + "）"
	}
	return ui.Row().Style(barButton).Label(label).Tooltip(tip).OnClick(fn).Children(func() {
		ui.Icon(icon).Style(s.FontSize(15))
		ui.Text(label)
	})
}

// openTags はタグの追加と削除のポップオーバーを開く。操作の帯があればそのタグのボタン、なければ選んでいるカードに付ける。
func (a *App) openTags() {
	items := liveItems(a.targets())
	if len(items) == 0 {
		return
	}
	at := a.barTagEl
	if !at.Valid() || len(items) < 2 {
		at = a.cellEls[a.selected.Peek()]
	}
	if !at.Valid() {
		at = a.gridEl
	}
	a.openTagsAt(tagAnchor{at, ui.SideTop}, items)
}

// openTagsHere は右クリックしたところにタグのポップオーバーを開く。
func (a *App) openTagsHere(items []*Item) {
	a.tagSpot.Set(a.menuAt)
	a.openTagsAt(tagAnchor{a.tagSpotEl, ui.SideBottom}, items)
}

// tagAnchor はタグのポップオーバーを付ける部品と、そのどちら側に出すか。
type tagAnchor struct {
	el   ui.Element
	side ui.Side
}

func (a *App) openTagsAt(at tagAnchor, items []*Item) {
	if !at.el.Valid() || len(items) == 0 {
		return
	}
	a.tagItems = items
	a.tagOpen.Set(false)
	a.tagAt.Set(at)
	a.ctx.After(16*time.Millisecond, func() { a.tagOpen.Set(true) })
}

func (a *App) tagPopover() {
	a.tagSpotEl = ui.Box().PassThrough(true).Style(s.Position(s.Absolute), s.Width(1), s.Height(1), s.Dynamic(func() s.Attr {
		p := a.tagSpot.Get()
		return s.Of(s.Left(p.X), s.Top(p.Y))
	}))
	ui.DynamicOn(a.tagAt.Get, func(at tagAnchor) {
		if !at.el.Valid() {
			return
		}
		ui.Popover(at.el, a.tagOpen, func(panel ui.Element) {
			panel.Label("タグを編集").Style(s.Width(280), s.Padding(8), s.Gap(2), popupIn(at.side))
			a.tagPanel(a.tagItems)
		}, ui.Placement{Side: at.side, Offset: 8})
	})
}

// trashLine は削除済みの項目の元の場所と削除した日時。
func (a *App) trashLine(it *Item) string {
	at := ""
	if t, err := time.Parse(time.RFC3339, it.TrashAt); err == nil {
		at = " ・ " + t.Local().Format("1/2 15:04") + " に削除"
	}
	return "元の場所：" + a.trashPlace(it) + at
}

// trashPlace は削除済みの項目が入っていたフォルダの道筋。
func (a *App) trashPlace(it *Item) string {
	if p := a.folderPath(it.Lib, it.TrashParent); p != "" {
		return p
	}
	return "フォルダなし"
}

func (a *App) folderPath(lib, id string) string {
	if id == "" {
		return ""
	}
	if l := a.lib(lib); l != nil {
		for _, f := range l.Folders.Peek() {
			if f.ID == id {
				return strings.Join(f.Path, " › ")
			}
		}
	}
	return ""
}
