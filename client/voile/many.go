package main

import (
	"fmt"
	"math"
	"slices"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/4OF-fof/patchouli/sdk/go/core"
	"github.com/4OF-fof/patchouli/sdk/kit"
)

// shared は選んだ項目の値を 1 つにまとめたもの。そろっていなければ mixed
type shared struct {
	value string
	mixed bool
}

func (v *shared) add(x string, first bool) {
	if first {
		v.value = x
	} else if x != v.value {
		v.mixed = true
	}
}

func (v shared) text() string {
	if v.mixed {
		return "複数の値"
	}
	return v.value
}

// tallies は名前ごとの数を、多い順、同じ数なら先に出てきた順に並べる。
type tallies struct {
	at   map[string]int
	list []tally
}

func (t *tallies) add(name string, n int) {
	if t.at == nil {
		t.at = map[string]int{}
	}
	i, ok := t.at[name]
	if !ok {
		i = len(t.list)
		t.at[name] = i
		t.list = append(t.list, tally{name: name})
	}
	t.list[i].n += n
}

func (t *tallies) sorted() []tally {
	slices.SortStableFunc(t.list, func(x, y tally) int { return y.n - x.n })
	return t.list
}

// parts は「画像 3・」「動画 1」のように数を添えた名前。1 種類だけなら数を付けない。
func (t *tallies) parts() []string {
	list := t.sorted()
	if len(list) == 1 {
		return []string{list[0].name}
	}
	out := make([]string, len(list))
	for i, x := range list {
		out[i] = x.name + " " + countText(x.n)
		if i < len(list)-1 {
			out[i] += "・"
		}
	}
	return out
}

// span は日時の範囲。
type span struct{ from, to time.Time }

func (p *span) add(t time.Time) {
	if t.IsZero() {
		return
	}
	if p.from.IsZero() || t.Before(p.from) {
		p.from = t
	}
	if t.After(p.to) {
		p.to = t
	}
}

func (p span) text() string {
	if p.from.IsZero() {
		return ""
	}
	if p.from.Equal(p.to) {
		return timeText(p.from)
	}
	const day = "2006/01/02"
	from, to := p.from.Local().Format(day), p.to.Local().Format(day)
	if from == to {
		return from
	}
	return from + "〜" + to
}

// gathered は選んだ項目の値をまとめたもの。kind は sameKind のときだけ意味を持つ。
type gathered struct {
	n                   int
	first               core.Item
	kind                Kind
	sameKind            bool
	tags                []tally
	folders             []string
	formats             []string
	dates               string
	memo, url, dims     shared
	trashPlace, trashAt shared
}

// gather は項目ごとには数えるだけにし、出す文字は最後に作る。10 万件を選んだときに項目ごとに文字を作ると、選ぶたびに引っかかる。
func (a *App) gather(items []*Item) gathered {
	type shape struct {
		ext, media string
		note       bool
	}
	g := gathered{n: len(items)}
	var tags, folders, formats, kinds tallies
	var dates, trashed span
	var oldest, newest float64
	var shapes []core.Item
	count := map[shape]int{}
	sized := true
	for i, it := range items {
		d := it.Data.Peek()
		if i == 0 {
			g.first = d
		}
		x := shape{d.Ext, d.Media, d.Note}
		if count[x]++; count[x] == 1 {
			shapes = append(shapes, d)
		}
		for _, t := range d.Tags {
			tags.add(t, 1)
		}
		folders.add(d.Folder, 1)
		if d.Mtime > 0 {
			if oldest == 0 || d.Mtime < oldest {
				oldest = d.Mtime
			}
			newest = max(newest, d.Mtime)
		}
		g.memo.add(d.Memo, i == 0)
		g.url.add(d.URL, i == 0)
		sized = sized && d.Width > 0 && d.Height > 0
		g.dims.mixed = g.dims.mixed || d.Width != g.first.Width || d.Height != g.first.Height
		if it.Trashed {
			g.trashPlace.add(a.trashPlace(it), i == 0)
			if t, err := time.Parse(time.RFC3339, it.TrashAt); err == nil {
				trashed.add(t)
			}
		}
	}
	for _, d := range shapes {
		n := count[shape{d.Ext, d.Media, d.Note}]
		formats.add(formatLabel(d), n)
		kinds.add(kindNames[kindOf(d)], n)
	}
	g.tags = tags.sorted()
	for _, f := range folders.sorted() {
		g.folders = append(g.folders, f.name)
	}
	g.formats = kinds.parts()
	if g.kind, g.sameKind = kindOf(g.first), len(kinds.list) <= 1; g.sameKind {
		g.formats = formats.parts()
	}
	g.dims.value = dimsText(g.first)
	if !g.sameKind || !sized || g.dims.value == "" {
		g.dims = shared{}
	}
	dates.add(mtimeOf(core.Item{Mtime: oldest}))
	dates.add(mtimeOf(core.Item{Mtime: newest}))
	g.dates = dates.text()
	g.trashAt.value = trashed.text()
	return g
}

// manyDetails は複数を選んだときの右の列。まとめて変えられるタグとフォルダだけを編集でき、ほかは読むだけにする。
func (a *App) manyDetails() {
	w := a.where.Peek()
	l := a.lib(w.Lib)
	if l == nil {
		return
	}
	items := ui.NewMemoFunc(func() []*Item {
		a.picks.Get()
		a.order.Get()
		return a.pickedItems()
	}, slices.Equal)
	sum := ui.NewMemoFunc(func() gathered {
		l.Facts.Get()
		return a.gather(items.Get())
	}, nil)
	formatFact := func() {
		fact("形式", func() {
			ui.Row().Style(s.Wrap(true)).Children(func() {
				ui.For(func() []string { return sum.Get().formats }, func(t string) string { return t }, func(t string) {
					ui.Text(t).Style(factText, s.NoShrink(true), oneLine)
				})
			})
		})
	}
	ui.Box().Style(previewBox).Children(func() { a.fan(items.Get, asideFan) })
	sheet(func() {
		ui.Text(func() string {
			g := sum.Get()
			noun := "項目"
			if g.sameKind {
				noun = kindNames[g.kind]
			}
			return fmt.Sprintf("%s 件の%s", countText(g.n), noun)
		}).Style(nameText, s.Padding(0, 0, 4)).ContentTransition(rollText)
		if w.Kind == PlaceTrash {
			kit.Section("ファイル", nil, func() {
				formatFact()
				sharedFact("元の場所", func() shared { return sum.Get().trashPlace })
				sharedFact("削除日時", func() shared { return sum.Get().trashAt })
			})
			return
		}
		ui.WatchFunc(items.Get, func(list, _ []*Item) {
			ui.OnCleanup(a.askDetails(l, slices.DeleteFunc(slices.Clone(list), func(it *Item) bool {
				d, ok := l.detailsOf(it)
				return ok && d.Size >= 0
			}), 150*time.Millisecond))
		}, slices.Equal)
		files := ui.NewMemoFunc(func() gatheredFiles {
			l.Known.Get()
			return l.gatherFiles(items.Get())
		}, nil)
		kit.Section("基本", nil, func() {
			a.tagFact(items.Get, func() []tally { return sum.Get().tags })
			a.folderFact(l, items.Get, func() []string { return sum.Get().folders })
			sharedFact("メモ", func() shared { return sum.Get().memo })
			sharedFact("URL", func() shared { return sum.Get().url })
		})
		kit.Section("ファイル", nil, func() {
			formatFact()
			sharedFact("解像度", func() shared { return sum.Get().dims })
			fact("合計サイズ", func() {
				ui.Text(func() string {
					if f := files.Get(); f.done {
						return sizeText(f.size)
					}
					return "計算中…"
				}).Style(factText, s.When(func() bool { return !files.Get().done }, s.TextColor(cFaint)))
			})
			textFact("更新日時", func() string { return sum.Get().dates })
		})
		rows := ui.NewMemoFunc(func() []sharedRow {
			if !sum.Get().sameKind {
				return nil
			}
			return files.Get().rows
		}, slices.Equal)
		ui.DynamicOn(func() string {
			if len(rows.Get()) == 0 {
				return ""
			}
			return rowsTitle(sum.Get().first)
		}, func(title string) {
			if title == "" {
				return
			}
			kit.Section(title, nil, func() {
				ui.For(rows.Get, func(r sharedRow) string { return r.label }, func(r sharedRow) {
					sharedFact(r.label, func() shared { return r.shared })
				})
			})
		})
	})
}

type sharedRow struct {
	label string
	shared
}

// gatheredFiles は大きさの合計と詳細の行をまとめたもの。done はすべての項目の答えがそろったか
type gatheredFiles struct {
	done bool
	size int64
	rows []sharedRow
}

func (l *Lib) gatherFiles(items []*Item) gatheredFiles {
	var g gatheredFiles
	for i, it := range items {
		d, ok := l.detailsOf(it)
		if !ok {
			return gatheredFiles{}
		}
		g.size += max(0, d.Size)
		if i == 0 {
			for _, r := range kindRows(d.Rows) {
				g.rows = append(g.rows, sharedRow{r.Label, shared{value: r.Value}})
			}
			continue
		}
		for j := range g.rows {
			g.rows[j].add(rowOf(d.Rows, g.rows[j].label), false)
		}
	}
	g.done = true
	return g
}

const fanMost = 5

// fanShape は扇の形。カードは w × h・角丸 radius で、箱の left・top に置き、下の端から pivot の高さを軸に回す。
// spread はカードを 1 枚ずらすごとの横と回転と下がり方で、[1] はカーソルを合わせて広げた形。rise は全体を持ち上げる高さ。
// newest なら最後に加わった項目を手前に重ね、そうでなければ前から出ていたカードを残し、最後に選んだ項目を手前に出す。
// count なら右下に件数の札を出す。motion はカードの動きで、nil なら fanMotion。tile はサムネイルのない項目の札で、nil なら一覧のカードと同じ札。
type fanShape struct {
	w, h, radius     float32
	left, top, pivot float32
	spread           [2]fanSpread
	rise             float64
	shadow           s.Attr
	newest, count    bool
	motion           func(it *Item) s.Attr
	tile             func(it *Item)
}

type fanSpread struct{ x, y, turn float64 }

var (
	fanRing   = s.BoxShadow{Spread: 1, Color: s.LightDark(s.RGBA(0, 0, 0, 0.1), s.RGBA(255, 255, 255, 0.16))}
	fanMotion = ui.Animate(&ui.Transition{Animation: moveOpen, Opacity: true, Pose: true, ExitDuration: fadeQuick.Duration})
	fanEnter  = s.Of(s.Enter(s.Opacity(0), s.Translate(0, 10), s.Rotate(0), s.Scale(0.94)), s.Exit(s.Opacity(0), s.Scale(0.9)))
	fanCount  = s.Of(s.Position(s.Absolute), s.Right(10), s.Bottom(10), s.Height(22), s.Padding(0, 8), s.Radius(11), center,
		s.FontSize(fsMeta), s.FontWeight(s.Bold), s.Background(s.RGBA(10, 10, 12, 0.72)), s.TextColor(s.RGB(255, 255, 255)))

	// asideFan は右の列の、選んだ項目の束
	asideFan = fanShape{w: 96, h: 124, radius: rMd, left: (wDetail - 1 - 32 - 96) / 2, top: (hPreview - 124) / 2, pivot: 0.5,
		spread: [2]fanSpread{{31, 4, 6.5}, {37, 6, 9}}, rise: 6, count: true,
		shadow: s.Shadow(fanRing, s.BoxShadow{Y: 8, Blur: 20, Color: s.LightDark(s.RGBA(0, 0, 0, 0.24), s.RGBA(0, 0, 0, 0.45))})}
)

// pose は n 枚の扇の i 枚目の置き方。wide ならカーソルを合わせて広げた形。
func (f fanShape) pose(i, n int, wide bool) s.Attr {
	sp := f.spread[0]
	if wide {
		sp = f.spread[1]
	}
	d := float64(i) - float64(n-1)/2
	return s.Of(s.Translate(float32(d*sp.x), float32(math.Pow(math.Abs(d), 1.6)*sp.y-f.rise)), s.Rotate(d*sp.turn))
}

// fan は項目の見本を扇状に重ね、カーソルを合わせる箱を返す。箱は親いっぱいに広げる。
func (a *App) fan(items func() []*Item, f fanShape) ui.Element {
	cards := ui.NewSignalFunc[[]*Item](nil, slices.Equal)
	ui.WatchFunc(items, func(list, _ []*Item) {
		if f.newest {
			cards.Set(list[max(0, len(list)-fanMost):])
			return
		}
		in := make(map[*Item]bool, len(list))
		for _, it := range list {
			in[it] = true
		}
		keep := slices.DeleteFunc(slices.Clone(cards.Peek()), func(it *Item) bool { return !in[it] })
		var rest []*Item
		for _, it := range list {
			if len(keep)+len(rest) >= fanMost {
				break
			}
			if !slices.Contains(keep, it) {
				rest = append(rest, it)
			}
		}
		keep = append(rest, keep...)
		if lead := a.item(a.selected.Peek()); in[lead] && (len(cards.Peek()) == 0 || !slices.Contains(keep, lead)) {
			keep = append(slices.DeleteFunc(keep, func(it *Item) bool { return it == lead }), lead)
		}
		cards.Set(keep[max(0, len(keep)-fanMost):])
	}, slices.Equal)
	over := ui.NewSignal(false)
	card := s.Of(s.Position(s.Absolute), s.Left(f.left), s.Top(f.top), s.Width(f.w), s.Height(f.h), s.Radius(f.radius),
		s.Background(cCard), s.Origin(0.5, f.pivot), f.shadow, fanEnter)
	clip := s.Of(fill, s.Radius(f.radius), s.Overflow(s.Clip))
	box := ui.Box().Style(absFill).OnHover(over.Set)
	box.Children(func() {
		ui.For(cards.Get, func(it *Item) string { return it.ID }, func(it *Item) {
			motion := fanMotion
			if f.motion != nil {
				motion = f.motion(it)
			}
			i := 0
			ui.Box().Style(card, motion, s.Dynamic(func() s.Attr {
				now := cards.Get()
				if at := slices.Index(now, it); at >= 0 {
					i = at
				}
				return f.pose(i, len(now), over.Get())
			})).Children(func() {
				ui.Box().Style(clip).Children(func() {
					a.thumbPic(it, f.h*1.5, nil, false, func() {
						if f.tile != nil {
							f.tile(it)
						} else {
							a.tile(it)
						}
					})
				})
			})
		})
		if f.count {
			ui.Box().Style(fanCount).Children(func() {
				ui.Text(func() string { return countText(len(items())) + " 件" }).ContentTransition(rollText)
			})
		}
	})
	return box
}
