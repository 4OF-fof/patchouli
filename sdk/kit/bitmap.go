package kit

import (
	"bytes"
	"image"

	"github.com/egoist/mygo/ui"
)

// DecodeNear は data を、長い辺が side を下回らない範囲で縮めて読む。side より大きいまま返すことがあり、残りは描くときに縮める。
// ui.DecodeBitmapScaled は 1 画素に元の画素を整数個ずつ平均するので、1.2 倍のような半端な縮小では線が段になる。割り切れる縮小だけを任せる。
func DecodeNear(data []byte, side int) (*ui.Bitmap, error) {
	if c, _, err := image.DecodeConfig(bytes.NewReader(data)); err == nil {
		if long := max(c.Width, c.Height); long > side {
			k := long / side
			side = (long + k - 1) / k
		}
	}
	return ui.DecodeBitmapScaled(data, side)
}
