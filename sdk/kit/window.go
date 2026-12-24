package kit

import (
	"runtime"

	"github.com/egoist/mygo"
)

// NewWindow はウィンドウを開く。どのウィンドウもここから開く。
// Windows では最大化した普通のウィンドウに G-SYNC が働き、画面が動くたびにリフレッシュレートが変わってちらつく。透過のウィンドウなら働かないので、地を不透明に塗ったまま透過で開く。
func NewWindow(opts mygo.WindowOptions) *mygo.Window {
	opts.TitleBarStyle, opts.TitleBarHeight = mygo.TitleBarHidden, HTitle
	opts.Transparent = runtime.GOOS == "windows"
	return mygo.NewWindow(opts)
}
