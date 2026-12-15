package note

import (
	"slices"
	"strings"
	"unicode/utf8"
)

// maxDiff は比べるときの違いの上限。超えたら、違う所の始まりから終わりまでを 1 つの編集にする。
const maxDiff = 1000

// diff は a を b にする編集。行ごとに比べ、変わった行は文字ごとに比べる。
func diff(a, b string) []Edit {
	return compare(nil, 0, a, b, lines, runes)
}

func lines(s string) []string { return strings.SplitAfter(s, "\n") }

func runes(s string) []string { return strings.Split(s, "") }

// compare は at から始まる a を b にする編集を out に足す。splits は比べる単位で、大きいほうから順に使う。
func compare(out []Edit, at int, a, b string, splits ...func(string) []string) []Edit {
	from, endA, endB := trim(a, b)
	if from == endA && from == endB {
		return out
	}
	at += from
	a, b = a[from:endA], b[from:endB]
	whole := append(out, Edit{at, at + len(a), b})
	if len(splits) == 0 || a == "" || b == "" {
		return whole
	}
	as, bs := splits[0](a), splits[0](b)
	same, ok := common(as, bs)
	if !ok {
		return whole
	}
	i, j := 0, 0
	for _, m := range append(same, [2]int{len(as), len(bs)}) {
		x, y := strings.Join(as[i:m[0]], ""), strings.Join(bs[j:m[1]], "")
		out = compare(out, at, x, y, splits[1:]...)
		at += len(x)
		if m[0] < len(as) {
			at += len(as[m[0]])
		}
		i, j = m[0]+1, m[1]+1
	}
	return out
}

// distance は a を b にする編集の大きさ。行で区切ると大きめに出るので、文字だけで比べる。
func distance(a, b string) int {
	n := 0
	for _, e := range compare(nil, 0, a, b, runes) {
		n += e.End - e.Start + len(e.Text)
	}
	return n
}

// trim は a と b の前後の同じ部分を除いた範囲。文字の途中では分けない。
func trim(a, b string) (from, endA, endB int) {
	for from < len(a) && from < len(b) && a[from] == b[from] {
		from++
	}
	for from > 0 && (!starts(a, from) || !starts(b, from)) {
		from--
	}
	endA, endB = len(a), len(b)
	for endA > from && endB > from && a[endA-1] == b[endB-1] {
		endA--
		endB--
	}
	for !starts(a, endA) || !starts(b, endB) {
		endA++
		endB++
	}
	return from, endA, endB
}

func starts(s string, i int) bool { return i >= len(s) || utf8.RuneStart(s[i]) }

// common は a と b に共通する要素の組を前から順に返す（Myers の差分）。違いが maxDiff を超えたら ok は false。
func common(a, b []string) (pairs [][2]int, ok bool) {
	limit := min(len(a)+len(b), maxDiff)
	v := make([]int, 2*limit+3)
	// 対角線 k に、違い d-1 までで届いた所から進む先。down は b の要素を足したか
	from := func(v []int, mid, d, k int) (x int, down bool) {
		if k == -d || k != d && v[mid+k-1] < v[mid+k+1] {
			return v[mid+k+1], true
		}
		return v[mid+k-1], false
	}
	var trace [][]int
	for d := 0; d <= limit; d++ {
		mid := limit + 1
		trace = append(trace, slices.Clone(v[mid-d-1:mid+d+2]))
		for k := -d; k <= d; k += 2 {
			x, down := from(v, mid, d, k)
			if !down {
				x++
			}
			y := x - k
			for x < len(a) && y < len(b) && a[x] == b[y] {
				x++
				y++
			}
			v[mid+k] = x
			if x >= len(a) && y >= len(b) {
				return back(trace, len(a), len(b), from), true
			}
		}
	}
	return nil, false
}

// back は common の道を終わりからたどる。
func back(trace [][]int, x, y int, from func(v []int, mid, d, k int) (int, bool)) (pairs [][2]int) {
	for d := len(trace) - 1; d >= 0; d-- {
		k := x - y
		px, down := from(trace[d], d+1, d, k)
		py := px - k + 1
		if down {
			py = px - k - 1
		}
		for x > px && y > py {
			x--
			y--
			pairs = append(pairs, [2]int{x, y})
		}
		x, y = px, py
	}
	slices.Reverse(pairs)
	return pairs
}
