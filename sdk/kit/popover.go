package kit

import (
	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
)

// Popover は open の間、anchor の隣に look の面を出す。
// myGo の面は anchor に付いて動き、スクロールで隠れた anchor に付けると画面の外に出るため、開くときに anchor を見える所まで送り、anchor が隠れたら閉じる。
func Popover(look s.Attr, anchor ui.Element, open *ui.Signal[bool], body func(panel ui.Element), at ui.Placement) {
	ui.Popover(anchor, open, func(panel ui.Element) {
		anchor.ScrollIntoView(ui.ScrollIntoViewOptions{})
		ui.Watch(anchor.InView(ui.InViewOptions{}).Get, func(in, was bool) {
			if was && !in {
				open.Set(false)
			}
		})
		panel.Style(look)
		body(panel)
	}, at)
}

// PickList はポップオーバーやダイアログの中の、検索や開閉で行が増減する一覧。高さは limit まで。
// myGo はパネルの高さが変わるたびに位置を決め直すため、行が減っても一覧を縮めず、開いてから最も高かったときの高さに保つ。
// all は開閉で増える行も含めた高さ。渡すと初めからその高さにする。pad はパネルの左右の余白。
func PickList(pad, limit float32, all func() float32, body func()) {
	list := ui.ScrollView().Style(Bleed(pad), s.MaxHeight(limit))
	size := list.Size()
	tall := float32(0)
	list.Children(func() {
		ui.Column().Style(s.Padding(0, pad), s.Dynamic(func() s.Attr {
			tall = max(tall, size.Get().Height)
			if all != nil {
				tall = max(tall, min(all(), limit))
			}
			return s.MinHeight(tall)
		})).Children(body)
	})
}
