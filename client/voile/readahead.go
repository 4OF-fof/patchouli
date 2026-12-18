package main

import (
	"cmp"
	"slices"
	"strings"

	"github.com/egoist/mygo/ui"
)

const (
	// aheadNext と aheadBack は、送っている向きとその逆に先読みする数。キーを押し続けても読み終わるだけ先まで読む
	aheadNext = 8
	aheadBack = 2
	// aheadSide はまだ送っていないときに、前と次のそれぞれに先読みする数
	aheadSide = 5
	// aheadDecoded はコアに PNG にしてもらう画像を先読みする数。変換が重いので近いものだけにする
	aheadDecoded = 2
)

// readAhead は前後へ送ると出る画像を、出すときの大きさで先に読んでおく。row は送る並びと、その中で出している項目の番号。
// 開いた項目が置き場所に着くまでは読まない。飛んでいるあいだに大きな画像を読むと、コマを落とす。
func (a *App) readAhead(vs *viewerState, row func() ([]*Item, int)) {
	landed := ui.NewSignal(false)
	ui.OnCleanup(vs.ctx.After(landing, func() { landed.Set(true) }))
	ui.WatchFunc(func() []picKey {
		list, at := row()
		if at < 0 || !landed.Get() || vs.stage.Get().Width == 0 {
			return nil
		}
		next, back, dir := aheadNext, aheadBack, vs.dir.Peek()
		if dir == 0 {
			next, back, dir = aheadSide, aheadSide, 1
		}
		var keys []picKey
		add := func(far, step int) {
			i := at + far*step
			if i < 0 || i >= len(list) {
				return
			}
			key := a.wholeKey(list[i], vs, 0)
			if key.src != "" && (far <= aheadDecoded || !strings.HasPrefix(key.src, decodedSrc)) {
				keys = append(keys, key)
			}
		}
		for far := 1; far <= max(next, back); far++ {
			if far <= next {
				add(far, dir)
			}
			if far <= back {
				add(far, -dir)
			}
		}
		return keys
	}, func(keys, _ []picKey) { a.thumbs.Ahead(vs, keys) }, slices.Equal)
	ui.OnCleanup(func() { a.thumbs.Ahead(vs, nil) })
}

// wholeKey は全体を収めて出すときに読む元の画像。seen は項目の大きさがわからないときに使う、届いた画像の縦横比で、まだなければ 0。
func (a *App) wholeKey(it *Item, vs *viewerState, seen float32) picKey {
	d, side := it.Data.Get(), float32(0)
	if shape := cmp.Or(shapeOf(d.Width, d.Height), seen); shape > 0 {
		_, _, w, h := fitIn(vs.area(), shape)
		side = max(w, h)
	} else {
		// 縦横比がわかると枠が広がりうるので、読み直さずに済む大きさで読む
		st := vs.stage.Get()
		side = max(st.Width, st.Height)
	}
	return picKey{a.fullSource(it, d), fullSide(vs.ctx, side)}
}
