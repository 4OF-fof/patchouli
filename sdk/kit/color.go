package kit

import (
	"hash/fnv"

	s "github.com/egoist/mygo/style"
)

var hues = []float32{235, 60, 150, 300, 20, 190, 95, 340}

// LibColor はライブラリの印の色。id から決めるので、並び順が変わっても、どのアプリでも同じになる。
func LibColor(id string) s.Color {
	h := fnv.New32a()
	h.Write([]byte(id))
	hue := hues[h.Sum32()%uint32(len(hues))]
	return s.LightDark(s.Oklch(0.56, 0.1, hue), s.Oklch(0.7, 0.1, hue))
}
