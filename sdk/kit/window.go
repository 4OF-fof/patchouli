// Package kit は、左の列・真ん中・右の列で組む myGo のアプリの骨組み。
// 窓・3 つの列の並べ方と開閉・履歴・知らせとポップオーバーの仕組み・アイコンを持つ。配色・寸法・動き・部品の見た目は持たず、アプリから受け取る。
package kit

import "github.com/egoist/mygo"

// NewWindow は題名の帯を隠したウィンドウを開く。どのウィンドウもここから開く。TitleBarHeight には上の帯の高さを渡す。
func NewWindow(opts mygo.WindowOptions) *mygo.Window {
	opts.TitleBarStyle = mygo.TitleBarHidden
	return mygo.NewWindow(opts)
}
