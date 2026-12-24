package main

import (
	"errors"
	"slices"
	"strings"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/4OF-fof/patchouli/sdk/go/core"
	"github.com/4OF-fof/patchouli/sdk/kit"
)

const (
	// nearMost は AI 検索で出す件数
	nearMost = 20
	// nearItems は右の列に出す似ている項目の件数
	nearItems = 6
	// nearWait を過ぎても答えがなければ、AI モデルの起動を待っていることを出す
	nearWait = 300 * time.Millisecond
)

// 検索の結果の切り替え
const (
	sideWords = iota
	sideNear
)

// nearby は検索の語に内容が近い項目を AI で探した結果。どこを見てどう絞っていたときのものかを一緒に持つ。作ったあとは変えない。
type nearby struct {
	where  Where
	query  string
	filter *Filter
	cond   *Cond
	done   bool
	hits   []nearHit
}

// nearHit の At は動画と音声の当たったところの始まり（秒）
type nearHit struct {
	ID string  `json:"id"`
	At float64 `json:"at"`
}

func (n *nearby) ids() []string {
	ids := make([]string, len(n.hits))
	for i, h := range n.hits {
		ids[i] = h.ID
	}
	return ids
}

// nearNow は一覧に出している AI の結果。名前・タグ・メモの結果を出していれば nil。
func (a *App) nearNow() *nearby {
	if a.side.Get() != sideNear {
		return nil
	}
	return a.near.Get()
}

// hitTime は出している AI の結果で、項目の当たった時刻。なければ 0。
func (a *App) hitTime(id string) time.Duration {
	n := ui.Untrack(a.nearNow)
	if n == nil {
		return 0
	}
	for _, h := range n.hits {
		if h.ID == id {
			return time.Duration(h.At * float64(time.Second))
		}
	}
	return 0
}

// searchNear は検索欄の語に内容が近い項目を探して一覧に出す。
func (a *App) searchNear() {
	n := &nearby{where: a.where.Peek(), query: strings.TrimSpace(a.query.Peek()), filter: a.filter.Peek(), cond: ui.Untrack(a.condNow)}
	if n.query == "" {
		return
	}
	a.side.Set(sideNear)
	if old := a.near.Peek(); old == nil || !old.same(n) {
		a.askNear(n)
	}
}

func (n *nearby) same(o *nearby) bool {
	return n.where == o.where && n.query == o.query && n.filter == o.filter && n.cond == o.cond
}

func (a *App) askNear(n *nearby) {
	a.nearRest()
	a.near.Set(n)
	a.nearSlow.Set(false)
	a.nearRest = a.ctx.After(nearWait, func() { a.nearSlow.Set(true) })
	go func() {
		hits, err := a.nearHits(n)
		a.post(func() {
			if a.near.Peek() != n {
				return
			}
			a.nearRest()
			if err != nil {
				a.dropNear()
				if !errors.Is(err, core.ErrLost) {
					a.ctx.ToastAction(err.Error(), "設定を開く", func() { a.showCoreWindow("ai") })
				}
				return
			}
			found := *n
			found.done, found.hits = true, hits
			a.near.Set(&found)
		})
	}()
}

func (a *App) dropNear() {
	a.nearRest()
	a.near.Set(nil)
	a.side.Set(sideWords)
}

// nearHits は n で見ている範囲の項目から、内容が近い順にコアに問い合わせる。ふつうの検索と同じ範囲から探す。
func (a *App) nearHits(n *nearby) (hits []nearHit, err error) {
	p := map[string]any{"library": n.where.Lib, "query": n.query, "limit": nearMost}
	w := n.where
	if len(chipsOf(w)) == 0 {
		w = Where{}
	}
	var ids []string
	switch {
	case n.cond != nil:
		ids, err = a.matchCond(n.where.Lib, n.cond, "")
	case n.filter != nil || w != Where{}:
		err = a.call("items.match", a.withToday(map[string]any{"library": n.where.Lib, "condition": conditionOf(w, n.filter)}), &ids)
	default:
		return hits, a.call("search.content", p, &hits)
	}
	if err != nil || len(ids) == 0 {
		return nil, err
	}
	p["ids"] = ids
	return hits, a.call("search.content", p, &hits)
}

// followNear は絞り込みを変えたら探し直し、場所か検索の語を変えたら AI の結果を手放す。
func (a *App) followNear() {
	ui.WatchFunc(func() *nearby {
		return &nearby{where: a.where.Get(), query: strings.TrimSpace(a.query.Get()), filter: a.filter.Get(), cond: a.condNow()}
	}, func(now, _ *nearby) {
		switch n := a.near.Peek(); {
		case n == nil || n.same(now):
		case n.where == now.where && n.query == now.query:
			a.askNear(now)
		default:
			a.dropNear()
		}
	}, (*nearby).same)
}

// nearCount は AI の結果の件数。
func (a *App) nearCount() int {
	n := a.near.Get()
	if n == nil {
		return 0
	}
	l := a.lib(n.where.Lib)
	if l == nil {
		return 0
	}
	l.Changed.Get()
	count := 0
	for _, h := range n.hits {
		if l.items[h.ID] != nil {
			count++
		}
	}
	return count
}

var (
	aiMark = s.Of(center, s.Height(16), s.NoShrink(true), s.Padding(0, 5), s.Radius(rSm), s.FontSize(fsTiny), s.FontWeight(s.Bold),
		s.Background(cAccentSoft), s.TextColor(cAccentInk))
	nearSwitch  = s.Of(rowC, s.NoShrink(true), s.Gap(2), s.Padding(2), s.Radius(rMd+2), s.Background(cCard))
	nearSegment = s.Of(rowC, s.Height(24), s.NoShrink(true), s.Gap(6), s.Padding(0, 10), s.Radius(rMd), s.FontSize(fsMeta), s.TextColor(cInk2),
		s.Cursor(s.CursorPointer), faceMotion, s.Hover(s.TextColor(cInk)),
		s.Checked(s.Background(cPaper), s.TextColor(cInk), s.Shadow(s.BoxShadow{Y: 1, Blur: 2, Color: s.RGBA(0, 0, 0, 0.14)})))
	nearGrid = s.Of(s.Direction(s.Horizontal), s.Wrap(true), s.Gap(6), s.Padding(4, 0, 0))
	nearCard = s.Of(s.Width((wDetail-33-12)/3), s.Height(72), s.Radius(rSm), s.Overflow(s.Clip), s.Background(cCard),
		s.Cursor(s.CursorPointer), faceMotion, s.Hover(s.Opacity(0.86)))
)

func aiBadge() { ui.Box().Style(aiMark).Children(func() { ui.Text("AI") }) }

// nearBar は AI 検索をしたあとの一覧の上に出す、結果の切り替え。
func (a *App) nearBar() {
	ui.Show(func() bool { return a.near.Get() != nil && a.canFilter() }, func() {
		ui.Box().Style(foldIn, s.NoShrink(true)).Children(func() {
			ui.Row().Style(filterRow, a.paneRow()).Children(func() {
				seg := ui.SegmentedBase(a.side)
				seg.Group.Style(nearSwitch).Label("検索結果の種類").Children(func() {
					seg.Segment().Style(nearSegment).Label("名前・タグ・メモ").Children(func() {
						ui.Text("名前・タグ・メモ")
						ui.Text(func() string { return numberText(a.words.Get()) }).Style(s.TextColor(cMuted))
					})
					seg.Segment().Style(nearSegment).Label("内容").Children(func() {
						ui.Text("内容")
						aiBadge()
						ui.Show(func() bool { n := a.near.Get(); return n == nil || n.done }, func() {
							ui.Text(func() string { return numberText(a.nearCount()) }).Style(s.TextColor(cMuted))
						}, func() {
							ui.Spinner().Style(s.Width(12), s.Height(12), s.NoShrink(true))
						})
					})
				})
			})
		})
	})
}

// warming は AI モデルの起動を待っているあいだのページ。
func (a *App) warming() {
	ui.Column().Style(a.paneFill(), center).Children(func() {
		ui.Column().Style(stateCard).Children(func() {
			ui.Box().Style(stateIcon, s.Background(s.Transparent)).Children(func() { ui.Spinner().Style(s.Width(24), s.Height(24)) })
			ui.Text("AI モデルを起動しています").Style(stateHead)
		})
	})
}

// nearSection は似ている項目の節。なければ節ごと出さない。
func (a *App) nearSection(l *Lib, it *Item) {
	ids := ui.NewSignalFunc[[]string](nil, slices.Equal)
	ui.OnCleanup(a.ctx.After(120*time.Millisecond, func() {
		go func() {
			var hits []nearHit
			if a.call("search.near", map[string]any{"library": l.ID, "id": it.ID, "limit": nearItems}, &hits) != nil {
				return
			}
			a.post(func() { ids.Set((&nearby{hits: hits}).ids()) })
		}()
	}))
	list := ui.NewMemoFunc(func() []*Item {
		l.Changed.Get()
		var out []*Item
		for _, id := range ids.Get() {
			if x := l.items[id]; x != nil {
				out = append(out, x)
			}
		}
		return out
	}, slices.Equal)
	ui.Show(func() bool { return len(list.Get()) > 0 }, func() {
		kit.Section("似ている項目", nil, func() {
			ui.Row().Style(nearGrid).Children(func() {
				ui.For(list.Get, func(x *Item) string { return x.ID }, func(x *Item) {
					name := func() string { return titleOf(x.Data.Get()) }
					ui.Box().Style(nearCard).Label(name).Tooltip(name).OnClick(func() { a.openViewer(x.ID) }).Children(func() {
						a.thumbPic(x, wDetail/3, nil, false, func() {
							ui.Column().Style(fill, center, s.Gap(4), s.Padding(0, 6)).Children(func() {
								ui.Icon(func() *ui.SVG { return kindIcon(kindOf(x.Data.Get())) }).Style(s.FontSize(18), s.TextColor(cMuted))
								ui.Text(name).Style(s.MaxWidth(s.Fill), s.FontSize(fsTiny), s.TextColor(cInk2), oneLine)
							})
						})
					})
				})
			})
		})
	})
}
