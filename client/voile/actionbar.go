package main

import (
	"fmt"
	"strings"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// hBar は操作の帯の高さ、barBottom は一覧の下の端との間。
const (
	hBar      = 44
	barBottom = 16
)

var (
	barShadow = s.BoxShadow{Y: 6, Blur: 24, Color: s.RGBA(0, 0, 0, 0.22)}
	actionBar = s.Of(rowC, s.Height(hBar), s.Gap(2), s.Padding(0, 6, 0, 14), s.Radius(rLg), s.Background(cCard),
		s.BorderWidth(1), s.BorderColor(cLine), s.Shadow(barShadow), s.FontSize(fsControl), s.TextColor(cInk),
		ui.Animate(&ui.Transition{Animation: springLift, Opacity: true, Pose: true}),
		s.Enter(s.Opacity(0), s.Y(12)), s.Exit(s.Opacity(0), s.Y(8)))
	barButton = s.Of(rowC, s.Height(32), s.Gap(6), s.Padding(0, 10), s.Radius(rMd), s.TextColor(cInk), pressFace, s.Pressed(s.Scale(0.97)))
	barSep    = s.Of(s.Width(1), s.Height(20), s.Background(cLine), s.Margin(0, 6))
)

// actionBarView は一覧の下に浮かべる操作の帯。複数を選んでいるときに出し、削除済みでは 1 件でも出す。
func (a *App) actionBarView() {
	many := func() bool {
		n := a.pickCount()
		k := a.where.Get().Kind
		return a.viewer.Get() == "" && k != PlaceClassify && (n > 1 || n == 1 && k == PlaceTrash)
	}
	ui.Row().Style(a.paneFill(), s.Top(s.Auto), s.Bottom(barBottom), s.Justify(s.Center)).PassThrough(true).Children(func() {
		ui.Show(many, func() {
			trash := a.where.Peek().Kind == PlaceTrash
			bar := ui.Row().Style(actionBar)
			a.trayBar(bar)
			a.dragScroller(bar, 1)
			bar.Children(func() {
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

// openTags はタグの追加と削除のポップオーバーを開く。操作の帯があればそのタグのボタン、なければ選んでいるカードに付ける。カードが見えていなければ上の帯の下の中央に出す。
func (a *App) openTags() {
	items := liveItems(a.targets())
	if len(items) == 0 {
		return
	}
	at := ui.Rect{X: (a.ctx.Size().Peek().Width - wTagPanel) / 2, Y: hToolbar}
	if bar := a.barTagEl; bar.Valid() && len(items) > 1 {
		at = bar.Bounds()
	} else if card := a.cellEls[a.selected.Peek()]; card.Valid() {
		c, g := card.Bounds(), a.gridEl.Bounds()
		if top, bottom := max(c.Y, g.Y), min(c.Y+c.H, g.Y+g.H); top < bottom {
			at = ui.Rect{X: c.X, Y: top, W: c.W, H: bottom - top}
		}
	}
	a.openTagsAt(at, items)
}

// openTagsHere は右クリックしたところにタグのポップオーバーを開く。
func (a *App) openTagsHere(items []*Item) {
	a.openTagsAt(ui.Rect{X: a.menuAt.X, Y: a.menuAt.Y, W: 1, H: 1}, items)
}

// openTagsAt は at の下にタグのポップオーバーを開く。at は開いたときの場所で、タグが増えて押したボタンが動いても、ポップオーバーは動かない。
func (a *App) openTagsAt(at ui.Rect, items []*Item) {
	if len(items) == 0 {
		return
	}
	a.tagItems = items
	a.tagOpen.Set(false)
	a.tagAt.Set(at)
	a.ctx.After(16*time.Millisecond, func() { a.tagOpen.Set(true) })
}

// tagGap はタグのポップオーバーと付ける場所の間、tagEdge はウィンドウの端との間。
const (
	tagGap  = 8
	tagEdge = 4
)

func (a *App) tagPopover() {
	spot := ui.Box().PassThrough(true).Style(s.Position(s.Absolute), s.Dynamic(func() s.Attr {
		at := a.tagAt.Get()
		return s.Of(s.Left(at.X), s.Top(at.Y), s.Width(at.W), s.Height(at.H))
	}))
	ui.Popover(spot, a.tagOpen, func(panel ui.Element) {
		panel.Label("タグを編集").Style(s.Width(wTagPanel), s.Padding(0), popupIn(ui.SideBottom))
		a.tagPanel(a.tagItems)
	}, ui.Placement{Side: ui.SideBottom, Offset: tagGap, EdgeMargin: tagEdge})
}

// tagRoom はタグのポップオーバーの枠の内側の高さ。下に収まらなければ縮め、tagRoomLeast も空いていなければ、広いほうに出るようにする。上に出すときは上の帯にかからない高さまでにする。
func (a *App) tagRoom() float32 {
	at, h := a.tagAt.Get(), a.ctx.Size().Get().Height
	room := h - (at.Y + at.H) - tagGap - tagEdge
	if room < tagRoomLeast {
		room = max(room, at.Y-tagGap-hToolbar)
	}
	return min(room, hTagPanel) - 2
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
