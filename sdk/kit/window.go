// Package kit は、左の列・真ん中・右の列で組む myGo のアプリの骨組み。
// 窓・3 つの列の並べ方と開閉・履歴・知らせとポップオーバーの仕組み・アイコンを持つ。配色・寸法・動き・部品の見た目は持たず、アプリから受け取る。
package kit

import (
	"runtime"

	"github.com/egoist/mygo"
)

// NewWindow は題名の帯を隠したウィンドウを開く。どのウィンドウもここから開く。TitleBarHeight には上の帯の高さを渡す。
// Windows では最大化した普通のウィンドウに G-SYNC が働き、画面が動くたびにリフレッシュレートが変わってちらつく。透過のウィンドウなら働かないので、地を不透明に塗ったまま透過で開く。
func NewWindow(opts mygo.WindowOptions) *mygo.Window {
	opts.TitleBarStyle = mygo.TitleBarHidden
	opts.Transparent = runtime.GOOS == "windows"
	return mygo.NewWindow(opts)
}
