package main

import (
	"fmt"
	"math"
	"slices"
	"strings"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown"
	"github.com/egoist/mygo/ui/video"

	"github.com/4OF-fof/patchouli/sdk/go/core"
)

var (
	viewerRoot = s.Of(absFill, s.Direction(s.Horizontal), s.Align(s.Stretch), s.Background(cStage),
		ui.Animate(&ui.Transition{Animation: fadeQuick, Opacity: true, ExitDuration: 180 * time.Millisecond}),
		s.Enter(s.Opacity(0)), s.Exit(s.Opacity(0)))
	viewerTop = s.Of(rowC, s.Height(hToolbar), s.NoShrink(true), s.Gap(6), s.Padding(0, 12))
	navSide   = s.Of(s.Position(s.Absolute), s.Width(40), s.Height(40), s.Radius(20), center, s.FontSize(20),
		s.TextColor(cInk), s.Background(cOverlay), s.Cursor(s.CursorPointer), s.Opacity(0),
		s.GroupHover(s.Opacity(1)), s.Hover(s.Scale(1.06)), s.Pressed(s.Scale(0.94)),
		ui.Animate(&ui.Transition{Animation: springLift, Opacity: true, Pose: true}))
	detailBox = s.Of(s.Width(wDetail), s.NoShrink(true), s.Background(cPaper), s.BorderWidth(0, 0, 0, 1), s.BorderColor(cLine),
		ui.Animate(&ui.Transition{Animation: springSoft, Size: true, Opacity: true}),
		s.Enter(s.Width(0), s.Opacity(0)), s.Exit(s.Width(0), s.Opacity(0)), s.Overflow(s.Clip))
	detailHead = s.Of(s.FontSize(fsTiny), s.FontWeight(s.Bold), s.TextColor(cMuted), s.LetterSpacing(0.4), s.Padding(16, 0, 6))
	playKnob   = s.Of(s.Width(34), s.Height(34), s.Radius(17), center, s.FontSize(15), s.Background(cInk), s.TextColor(cStage),
		s.Cursor(s.CursorPointer), s.Hover(s.Scale(1.06)), s.Pressed(s.Scale(0.94)), ui.Animate(&ui.Transition{Animation: springLift}))
)

func (a *App) openViewer(id string) {
	if a.item(id) == nil {
		return
	}
	if !a.picks.Peek()[id] {
		a.pickOne(id)
	}
	a.selected.Set(id)
	a.navDir.Set(0)
	a.viewer.Set(id)
	if it := a.item(id); it != nil && !it.Trashed {
		a.requestWork(it.Lib, []string{id}, "high")
	}
}

func (a *App) closeViewer() {
	id := a.viewer.Peek()
	if id == "" {
		return
	}
	a.scrollTo(id)
	a.viewer.Set("")
	a.ctx.After(16*time.Millisecond, func() {
		if a.gridEl.Valid() {
			a.gridEl.Focus()
		}
	})
}

func (a *App) step(d int) {
	shown := a.order.Peek()
	cur := a.viewer.Peek()
	i := slices.IndexFunc(shown, func(it *Item) bool { return it.ID == cur })
	if i < 0 {
		return
	}
	j := i + d
	if j < 0 || j >= len(shown) {
		return
	}
	next := shown[j]
	a.navDir.Set(d)
	a.viewer.Set(next.ID)
	a.pickOne(next.ID)
	if !next.Trashed {
		a.requestWork(next.Lib, []string{next.ID}, "high")
	}
}

const padMediaTop, padMediaX, padMediaBottom = 8, 64, 24

type viewerState struct {
	player *ui.Signal[*ui.VideoPlayer]
}

func (a *App) viewerLayer() {
	vs := &viewerState{player: ui.NewSignal[*ui.VideoPlayer](nil)}
	bar := ui.Current().TitleBar()
	root := ui.Row().Style(viewerRoot).Focusable().FocusRing(false).OnKey(func(ev ui.KeyEvent) bool { return a.viewerKey(ev, vs) })
	root.Children(func() {
		ui.Column().Style(s.Grow(1), s.MinWidth(0)).Group().Children(func() {
			a.viewerBar()
			stage := ui.Box().Style(s.Grow(1), s.MinHeight(0), s.Overflow(s.Clip))
			stage.ChildExit(s.Dynamic(func() s.Attr {
				return s.Of(s.Opacity(0), s.X(float32(-60*a.navDir.Get())))
			}))
			sz := stage.Size()
			ui.Watch(sz.Get, func(v, _ ui.Size) {
				a.stage.Set(v)
				if v.Width > 0 && !a.stageReady.Peek() {
					// 一覧のカードの位置が記録されたフレームのあとに項目を作り、測った枠へまっすぐ飛ばす
					a.post(func() { a.stageReady.Set(a.viewer.Peek() != "") })
				}
			})
			ui.OnCleanup(func() { a.stageReady.Set(false) })
			stage.Children(func() {
				ui.DynamicOn(a.staged.Get, func(id string) { a.media(id, vs) })
				ui.Box().Style(navSide, s.Left(16), s.Top(s.Percent(50)), s.Y(-20)).Tooltip("前へ（←）").
					OnClick(func() { a.step(-1) }).Children(func() { ui.Icon(icChevL) })
				ui.Box().Style(navSide, s.Right(16), s.Top(s.Percent(50)), s.Y(-20)).Tooltip("次へ（→）").
					OnClick(func() { a.step(1) }).Children(func() { ui.Icon(icChevR) })
			})
		})
		ui.Show(a.detail, func() {
			ui.Column().Style(detailBox).Children(func() {
				// 窓のボタンが右にあるときは、その下から中身を始める
				ui.Box().DragWindow().Style(s.NoShrink(true), s.Dynamic(func() s.Attr {
					if b := bar.Get(); b.Right > 0 {
						return s.Height(b.Bottom)
					}
					return s.Height(0)
				}))
				ui.DynamicOn(a.viewer.Get, a.details)
			})
		})
	})
	a.ctx.After(16*time.Millisecond, func() {
		if root.Valid() {
			root.Focus()
		}
	})
}

func (a *App) viewerBar() {
	c := ui.Current()
	bar := c.TitleBar()
	ui.Row().DragWindow().Style(viewerTop, s.Dynamic(func() s.Attr {
		right := float32(12)
		if !a.detail.Get() {
			right = bar.Get().Right + 8
		}
		return s.Padding(0, right, 0, 12)
	})).Children(func() {
		ui.Box().Style(iconButton).Tooltip("閉じる（Esc）").OnClick(a.closeViewer).Children(func() { ui.Icon(icClose).Style(s.FontSize(16)) })
		ui.Text(func() string {
			if it := a.item(a.viewer.Get()); it != nil {
				return titleOf(it.Data.Get())
			}
			return ""
		}).Style(titleText, s.Shrink(1), s.MinWidth(0))
		ui.Text(func() string {
			shown := a.order.Get()
			cur := a.viewer.Get()
			i := slices.IndexFunc(shown, func(it *Item) bool { return it.ID == cur })
			if i < 0 {
				return ""
			}
			return fmt.Sprintf("%s / %s", countText(i+1), countText(len(shown)))
		}).Style(crumbText, s.NoShrink(true)).ContentTransition(ui.ContentTransition{Numeric: true, Animation: springLift})
		ui.Spacer()
		ui.Show(func() bool { return !a.detail.Get() }, func() {
			ui.Box().Style(iconButton).Tooltip("詳細を表示（I）").OnClick(func() {
				a.detail.Set(true)
				a.persist()
			}).Children(func() { ui.Icon(icInfo).Style(s.FontSize(16)) })
		})
	})
}

func (a *App) viewerKey(ev ui.KeyEvent, vs *viewerState) bool {
	switch ev.Key {
	case ui.KeyEscape:
		a.closeViewer()
	case ui.KeyLeft:
		a.step(-1)
	case ui.KeyRight:
		a.step(1)
	case ui.KeySpace:
		if p := vs.player.Peek(); p != nil {
			togglePlay(p)
		} else {
			a.closeViewer()
		}
	case ui.KeyI:
		a.detail.Set(!a.detail.Peek())
		a.persist()
	case ui.KeyJ, ui.KeyL:
		if p := vs.player.Peek(); p != nil {
			d := 5 * time.Second
			if ev.Key == ui.KeyJ {
				d = -d
			}
			p.Seek(max(0, p.Position()+d))
		} else {
			return false
		}
	case ui.KeyM:
		if p := vs.player.Peek(); p != nil {
			p.SetMuted(!p.Muted())
		} else {
			return false
		}
	default:
		return false
	}
	return true
}

func togglePlay(p *ui.VideoPlayer) {
	if p.Playing() {
		p.Pause()
	} else {
		p.Play()
	}
}

func (a *App) media(id string, vs *viewerState) {
	it := a.item(id)
	if it == nil {
		return
	}
	d := it.Data.Peek()
	enter := s.Of()
	if dir := a.navDir.Peek(); dir != 0 {
		enter = s.Enter(s.Opacity(0), s.X(float32(60*dir)))
	}
	wrap := ui.Box().Style(absFill, s.Padding(padMediaTop, padMediaX, padMediaBottom), center,
		ui.Animate(&ui.Transition{Animation: springGlide, Opacity: true, Pose: true}), enter)
	wrap.Children(func() {
		switch kindOf(d) {
		case KindImage:
			a.imageView(it)
		case KindVideo, KindAudio:
			a.playerView(it, vs)
		case KindNote:
			a.noteView(it)
		default:
			ui.Column().Style(s.Width(260), s.Height(320), s.Radius(rLg), s.Overflow(s.Clip), ui.Animate(cellFly(it.ID))).Children(func() {
				a.tile(it)
			})
		}
	})
}

// imageView は元のファイルを読み、読み終えるまではサムネイルを同じ枠に出す。
func (a *App) imageView(it *Item) {
	var full *ui.Signal[ui.ImageSource]
	var first ui.ImageSource
	d := it.Data.Peek()
	if t := a.thumbSource(it, d); t != "" {
		if b := a.thumbs.Load(t, 720, a.post, func(b *ui.Bitmap) {
			if b != nil && full.Peek() == nil {
				full.Set(b)
			}
		}); b != nil {
			first = b
		}
	}
	if src := a.fileSource(it, d); src != "" && containsFold(decodable, d.Ext) {
		if b := a.thumbs.Load(src, 4096, a.post, func(b *ui.Bitmap) {
			if b != nil {
				full.Set(b)
			}
		}); b != nil {
			first = b
		}
	}
	full = ui.NewSignal(first)
	aspect := aspectOf(d)
	area := func() ui.Size {
		st := a.stage.Get()
		return ui.Size{Width: max(st.Width-2*padMediaX, 0), Height: max(st.Height-padMediaTop-padMediaBottom, 0)}
	}
	ui.Box().Style(fill).Children(func() {
		ui.Box().Style(s.Position(s.Absolute), s.Radius(rMd), s.Overflow(s.Clip), s.Background(cCard), ui.Animate(cellFly(it.ID)),
			s.Dynamic(func() s.Attr {
				x, y, w, h := fitIn(area(), aspect)
				return s.Of(s.Left(x), s.Top(y), s.Width(w), s.Height(h))
			})).Children(func() {
			ui.Show(func() bool { return full.Get() != nil }, func() {
				ui.Image(full.Get).Fit(ui.Contain).Style(fill).ContentTransition(ui.ContentTransition{Animation: fadeQuick})
			})
		})
	})
}

func fitIn(sz ui.Size, r float32) (x, y, w, h float32) {
	w, h = sz.Width, sz.Width/r
	if h > sz.Height {
		h, w = sz.Height, sz.Height*r
	}
	return (sz.Width - w) / 2, (sz.Height - h) / 2, w, h
}

func (a *App) playerView(it *Item, vs *viewerState) {
	d := it.Data.Peek()
	src := a.fileSource(it, d)
	var p *ui.VideoPlayer
	var err error
	switch {
	case src == "":
		err = fmt.Errorf("ファイルの場所を取得できません")
	case strings.HasPrefix(src, "http"):
		p, err = video.OpenURL(src)
	default:
		p, err = video.Open(src)
	}
	if err != nil {
		ui.Column().Style(s.Gap(8), s.Align(s.Center)).Children(func() {
			ui.Icon(kindIcon(kindOf(d))).Style(s.FontSize(32), s.TextColor(cMuted))
			ui.Text("再生に失敗しました：" + err.Error()).Style(stateBody)
		})
		return
	}
	vs.player.Set(p)
	ui.OnCleanup(func() {
		p.Close()
		if vs.player.Peek() == p {
			vs.player.Set(nil)
		}
	})
	audio := kindOf(d) == KindAudio
	ui.Column().Style(fill, s.Gap(12), s.Align(s.Center)).Children(func() {
		ui.Box().Style(s.Grow(1), s.Width(s.Fill), s.MinHeight(0), center).Children(func() {
			if audio {
				ui.Column().Style(s.Width(240), s.Height(240), s.Radius(rLg), s.Overflow(s.Clip), ui.Animate(cellFly(it.ID))).Children(func() {
					a.thumbView(it, 240, func(*Item) {})
				})
				return
			}
			ui.Video(p).Fit(ui.Contain).Style(fill, s.Radius(rMd), ui.Animate(cellFly(it.ID)))
		})
		a.transport(p)
	})
}

func (a *App) transport(p *ui.VideoPlayer) {
	seek := ui.NewSignal(0.0)
	ui.Effect(func() { seek.Set(p.Position().Seconds()) })
	ui.Effect(func() {
		if v := seek.Get(); ui.Untrack(func() bool { return math.Abs(v-p.Position().Seconds()) > 0.3 }) {
			p.Seek(time.Duration(v * float64(time.Second)))
		}
	})
	ui.Row().Style(rowC, s.Gap(12), s.Width(s.Fill), s.MaxWidth(720), s.NoShrink(true)).Children(func() {
		ui.Box().Style(playKnob).Tooltip("再生 / 一時停止（Space）").OnClick(func() { togglePlay(p) }).Children(func() {
			ui.Icon(func() *ui.SVG {
				if p.IsPlaying() {
					return icPause
				}
				return icPlay
			})
		})
		ui.Text(func() string { return clock(p.Position()) }).Style(crumbText, s.NoShrink(true))
		ui.Dynamic(func() {
			ui.Slider(seek, 0, max(p.Duration().Seconds(), 0.001)).Label("再生位置").Style(s.Grow(1))
		})
		ui.Text(func() string { return clock(p.Duration()) }).Style(crumbText, s.NoShrink(true))
	})
}

func clock(d time.Duration) string {
	t := int(d.Seconds())
	if t >= 3600 {
		return fmt.Sprintf("%d:%02d:%02d", t/3600, t/60%60, t%60)
	}
	return fmt.Sprintf("%d:%02d", t/60, t%60)
}

func (a *App) noteView(it *Item) {
	body := ui.NewSignal("")
	failed := ui.NewSignal("")
	lib, id := it.Lib, it.ID
	go func() {
		var text string
		err := a.call("notes.read", map[string]any{"library": lib, "id": id}, &text)
		a.post(func() {
			if err != nil {
				failed.Set(err.Error())
				return
			}
			body.Set(text)
		})
	}()
	ui.Column().Style(s.Width(s.Fill), s.MaxWidth(760), s.Height(s.Fill), s.Radius(rLg), s.Background(cPaper),
		s.BorderWidth(1), s.BorderColor(cLine), ui.Animate(cellFly(it.ID))).Children(func() {
		ui.ScrollView().Style(s.Grow(1), s.MinHeight(0)).Children(func() {
			ui.Column().Style(s.Padding(32, 40)).Children(func() {
				ui.Show(func() bool { return failed.Get() != "" }, func() {
					ui.Text(func() string { return "ノートの読み込みに失敗しました：" + failed.Get() }).Style(stateBody)
				}, func() {
					markdown.View(body.Get, nil)
				})
			})
		})
	})
}

// details は詳細の列。名前・形式・タグ（推奨タグを含む）・フォルダ・メモ・URL を出す。
func (a *App) details(id string) {
	it := a.item(id)
	if it == nil {
		return
	}
	suggested := ui.NewSignalFunc[[]string](nil, slices.Equal)
	load := func() {
		if it.Trashed {
			return
		}
		lib := it.Lib
		go func() {
			var out map[string][]string
			if a.call("tags.suggest", map[string]any{"library": lib, "ids": []string{id}}, &out) == nil {
				a.post(func() { suggested.Set(out[id]) })
			}
		}()
	}
	load()
	ui.Watch(suggestionsChanged.Get, func(_, _ int) { load() })
	data := it.Data.Get
	ui.ScrollView().Style(s.Grow(1), s.MinHeight(0)).Children(func() {
		ui.Column().Style(s.Padding(16, 16, 24)).Children(func() {
			a.detailName(it)
			ui.Text(func() string {
				d := data()
				var meta []string
				if !d.Note && d.Ext != "" {
					meta = append(meta, strings.ToUpper(d.Ext))
				}
				if dm := dimsText(d); dm != "" {
					meta = append(meta, dm)
				}
				if d.Mtime > 0 {
					meta = append(meta, time.UnixMilli(int64(d.Mtime)).Format("2006/01/02 15:04"))
				}
				return strings.Join(meta, " ・ ")
			}).Style(s.FontSize(fsMeta), s.TextColor(cMuted), s.Padding(4, 0, 0))
			if it.Trashed {
				ui.Text(a.trashLine(it)).Style(s.FontSize(fsMeta), s.TextColor(cMuted), s.Padding(4, 0, 0), s.LineHeight(1.5))
			}

			ui.Text("タグ").Style(detailHead)
			ui.Row().Style(s.Wrap(true), s.Gap(6)).Children(func() {
				ui.For(func() []string { return data().Tags }, func(t string) string { return t }, func(t string) {
					ui.Row().Style(tagChip, s.Gap(2), s.Padding(0, 4, 0, 8)).Children(func() {
						ui.Text(t)
						if !it.Trashed {
							ui.Box().Style(chipX).Label("「" + t + "」を削除").OnClick(func() { a.setTag([]*Item{it}, t, false) }).
								Children(func() { ui.Icon(icClose).Style(s.FontSize(10)) })
						}
					})
				})
				if !it.Trashed {
					var add ui.Element
					add = ui.Row().Style(addChip).Label("タグを追加").Tooltip("タグを追加（T）").
						OnClick(func() { a.openTagsAt(add, []*Item{it}) }).Children(func() {
						ui.Icon(icPlus).Style(s.FontSize(11))
						ui.Text("タグ")
					})
				} else {
					ui.Show(func() bool { return len(data().Tags) == 0 }, func() {
						ui.Text("タグはまだありません").Style(s.FontSize(fsMeta), s.TextColor(cFaint))
					})
				}
			})
			ui.Show(func() bool { return len(a.pendingSuggestions(data(), suggested.Get())) > 0 && !it.Trashed }, func() {
				ui.Row().Style(rowC, s.Gap(4), s.Padding(10, 0, 6), s.FontSize(fsTiny), s.TextColor(cMuted)).Children(func() {
					ui.Icon(icSpark).Style(s.FontSize(12), s.TextColor(cAccentInk))
					ui.Text("推奨タグ")
				})
				ui.Row().Style(s.Wrap(true), s.Gap(6)).Children(func() {
					ui.For(func() []string { return a.pendingSuggestions(data(), suggested.Get()) }, func(t string) string { return t }, func(t string) {
						ui.Row().Style(suggestChip).Tooltip("クリックでタグを追加").OnClick(func() { a.setTag([]*Item{it}, t, true) }).Children(func() {
							ui.Icon(icPlus).Style(s.FontSize(11))
							ui.Text(t)
						})
					})
				})
			})

			if !it.Trashed {
				ui.Text("フォルダ").Style(detailHead)
				ui.Row().Style(rowC, s.Gap(6)).Children(func() {
					ui.DynamicOn(func() string { return a.folderName(it.Lib, data().Folder) }, func(f string) {
						if f == "" {
							ui.Text("フォルダなし").Style(s.FontSize(fsMeta), s.TextColor(cFaint))
							return
						}
						ui.Row().Style(folderChip).Children(func() {
							ui.Icon(icFolder).Style(s.FontSize(12))
							ui.Text(f)
						})
					})
					ui.Row().Style(addChip).Label("フォルダを変更").Tooltip("フォルダへ移動（M）").OnClick(func() { a.openMove([]*Item{it}) }).
						Children(func() { ui.Text("変更") })
				})
			}
			ui.Show(func() bool { d := data(); return !d.Note && (!it.Trashed || d.Memo != "") }, func() {
				ui.Text("メモ").Style(detailHead)
				if it.Trashed {
					ui.Text(func() string { return data().Memo }).Style(s.FontSize(fsControl), s.TextColor(cInk2), s.LineHeight(1.6))
					return
				}
				a.memoField(it)
			})
			ui.Show(func() bool { return data().URL != "" }, func() {
				ui.Text("URL").Style(detailHead)
				ui.Text(func() string { return data().URL }).Style(s.FontSize(fsControl), s.TextColor(cAccentInk))
			})
		})
	})
}

var (
	chipX = s.Of(s.Width(16), s.Height(16), s.Radius(8), center, s.TextColor(cTagInk), s.Opacity(0.6), s.Cursor(s.CursorPointer),
		s.Hover(s.Opacity(1), s.Background(cHover)))
	addChip = s.Of(rowC, s.Height(24), s.Gap(3), s.Padding(0, 8), s.Radius(rSm), s.FontSize(fsMeta), s.TextColor(cMuted),
		s.BorderWidth(1), s.BorderColor(cLine), s.Cursor(s.CursorPointer), s.Hover(s.Background(cHover), s.TextColor(cInk)))
	memoBox = s.Of(s.FontSize(fsControl), s.LineHeight(1.6), s.Padding(6, 8), s.Radius(rMd))
)

// detailName は名前。削除済みでなければダブルクリックか Enter で変更できる。
func (a *App) detailName(it *Item) {
	nameStyle := s.Of(s.FontSize(fsName), s.FontWeight(s.Bold), s.TextColor(cInk), s.LineHeight(1.35))
	if it.Trashed {
		ui.Text(func() string { return titleOf(it.Data.Get()) }).Style(nameStyle)
		return
	}
	name := ui.NewSignal(it.Data.Peek().Name)
	ui.Watch(func() string { return it.Data.Get().Name }, func(v, _ string) { name.Set(v) })
	ui.Watch(name.Get, func(v, _ string) {
		if strings.TrimSpace(v) == "" {
			name.Set(it.Data.Peek().Name)
			return
		}
		if v != it.Data.Peek().Name {
			a.renameItems([]*Item{it}, []string{v})
		}
	})
	ui.EditableText(name).Label("名前").Tooltip("ダブルクリックで名前を変更").Style(nameStyle)
}

// memoField はメモの欄。フォーカスが外れたときに保存する。
func (a *App) memoField(it *Item) {
	memo := ui.NewSignal(it.Data.Peek().Memo)
	editing := false
	ui.Watch(func() string { return it.Data.Get().Memo }, func(v, _ string) {
		if !editing {
			memo.Set(v)
		}
	})
	ui.TextArea(memo).Lines(2, 12).Placeholder("メモを追加").Label("メモ").Style(memoBox).
		OnFocus(func(on bool) {
			editing = on
			if !on {
				a.setMemo(it, memo.Peek())
			}
		})
}

func (a *App) pendingSuggestions(d core.Item, sug []string) []string {
	var out []string
	for _, t := range sug {
		if !slices.Contains(d.Tags, t) {
			out = append(out, t)
		}
	}
	return out
}
