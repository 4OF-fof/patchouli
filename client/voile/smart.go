package main

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/4OF-fof/patchouli/sdk/go/core"
	"github.com/4OF-fof/patchouli/sdk/kit"
)

// Smart は条件に名前を付けたスマートフォルダ。Cond は書き換えずに差し替える。
type Smart struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Cond *Cond  `json:"cond"`
}

func smartIndex(list []Smart, id string) int {
	return slices.IndexFunc(list, func(sm Smart) bool { return sm.ID == id })
}

func (l *Lib) smart(id string) *Smart {
	list := l.Smarts.Get()
	if i := smartIndex(list, id); i >= 0 {
		return &list[i]
	}
	return nil
}

// smartNow は見ているスマートフォルダ。ほかの場所を見ていれば nil。
func (a *App) smartNow() *Smart {
	w := a.where.Get()
	if l := a.lib(w.Lib); l != nil && w.Kind == PlaceSmart {
		return l.smart(w.ID)
	}
	return nil
}

// condNow は見ているスマートフォルダの条件。変えて保存していなければ、変えたほうを返す。ほかの場所を見ていれば nil。
func (a *App) condNow() *Cond {
	sm := a.smartNow()
	if sm == nil {
		return nil
	}
	if d := a.draft.Get(); d != nil {
		return d
	}
	return sm.Cond
}

// setDraft は見ているスマートフォルダの条件を、保存せずに c に変える。保存した条件と同じになれば、変えていないことにする。
func (a *App) setDraft(c *Cond) {
	if sm := ui.Untrack(a.smartNow); sm == nil || c.equal(sm.Cond) {
		c = nil
	}
	a.draft.Set(c)
}

func (a *App) saveDraft() {
	sm, d := ui.Untrack(a.smartNow), a.draft.Peek()
	l := a.lib(a.where.Peek().Lib)
	if sm == nil || d == nil || l == nil {
		return
	}
	a.changeSmart(l, sm.ID, "「"+sm.Name+"」の条件を変更しました", func(sm *Smart) { sm.Cond = d })
	a.draft.Set(nil)
}

// setSmarts は l のスマートフォルダを差し替えて保存する。条件にはタグの名前と検索の語が入るので、秘匿ライブラリの分はコアで暗号化したものだけを残す。
// 中身を読んでいないあいだは、保存した分を上書きしないように何もしない。
func (a *App) setSmarts(l *Lib, list []Smart) {
	if !l.smartsReady {
		return
	}
	l.Smarts.Set(list)
	l.sealing++
	if !l.Info.Peek().Secret {
		if a.state.Smarts == nil {
			a.state.Smarts = map[string][]Smart{}
		}
		a.state.Smarts[l.ID] = list
		a.persist()
		return
	}
	n := l.sealing
	data, err := json.Marshal(list)
	if err != nil {
		return
	}
	go func() {
		var out sealedText
		err := a.call("library.seal", map[string]any{"library": l.ID, "text": string(data)}, &out)
		a.post(func() {
			switch {
			case l.sealing != n:
			case err != nil:
				a.fail("スマートフォルダの保存に失敗しました", err)
			default:
				if a.state.SealedSmarts == nil {
					a.state.SealedSmarts = map[string]string{}
				}
				a.state.SealedSmarts[l.ID] = out.Text
				a.persist()
			}
		})
	}()
}

type sealedText struct {
	Text string `json:"text"`
}

// unsealSmarts は暗号化したスマートフォルダを読む。主スレッドから呼ばない。
func (a *App) unsealSmarts(lib, sealed string) (list []Smart, err error) {
	var out sealedText
	if err = a.call("library.unseal", map[string]any{"library": lib, "text": sealed}, &out); err != nil {
		return nil, err
	}
	return list, json.Unmarshal([]byte(out.Text), &list)
}

// takeSmarts は読み込んだスマートフォルダを l に置く。err は復号できなかった理由。
// つながっていないなど、あとで読み直せる理由なら smartsReady を立てず、残っている暗号文を上書きしない。
func (a *App) takeSmarts(l *Lib, list []Smart, err error) {
	var refused *core.Error
	l.smartsReady = err == nil || !errors.Is(err, core.ErrLost) && (!errors.As(err, &refused) || core.IsCode(err, core.CodeFailed))
	a.fail("スマートフォルダの読み込みに失敗しました", err)
	l.Smarts.Set(slices.DeleteFunc(slices.Clone(list), func(sm Smart) bool { return sm.ID == "" || sm.Cond == nil }))
}

func (l *Lib) dropSmarts() {
	l.Smarts.Set(nil)
	l.SmartN.Set(nil)
	l.smartsReady = false
	l.counting.Add(1)
}

// countSmarts はスマートフォルダの件数を、1 つずつコアに聞いて数え直す。途中でもう一度呼ばれたら前の分はやめる。
func (a *App) countSmarts(l *Lib) {
	list, counts := l.Smarts.Peek(), maps.Clone(l.SmartN.Peek())
	if counts == nil {
		counts = map[string]int{}
	}
	n := l.counting.Add(1)
	go func() {
		for _, sm := range list {
			if l.counting.Load() != n {
				return
			}
			ids, err := a.matchCond(l.ID, sm.Cond, "")
			if errors.Is(err, core.ErrLost) {
				return
			}
			if err == nil {
				counts[sm.ID] = len(ids)
			}
		}
		a.post(func() {
			if l.counting.Load() == n {
				l.SmartN.Set(counts)
			}
		})
	}()
}

// undoSmarts は l のスマートフォルダを元に戻す手順 put を積む。中身を読んでいないあいだは戻せない。
func (a *App) undoSmarts(l *Lib, put func()) int {
	return a.pushUndo(l.ID, func() error {
		done := make(chan error, 1)
		a.post(func() {
			if !l.smartsReady {
				done <- errors.New("ライブラリが開かれていません")
				return
			}
			put()
			a.countSmarts(l)
			done <- nil
		})
		return <-done
	})
}

// changeSmart は id のスマートフォルダを変えて保存し、元に戻せるようにする。text があれば知らせる。
func (a *App) changeSmart(l *Lib, id, text string, change func(sm *Smart)) {
	list := slices.Clone(l.Smarts.Peek())
	i := smartIndex(list, id)
	if i < 0 {
		return
	}
	was := list[i]
	change(&list[i])
	now := list[i]
	if now == was {
		return
	}
	a.setSmarts(l, list)
	a.countSmarts(l)
	step := a.undoSmarts(l, func() {
		list := slices.Clone(l.Smarts.Peek())
		i := smartIndex(list, id)
		if i < 0 {
			return
		}
		if list[i].Name == now.Name {
			list[i].Name = was.Name
		}
		if list[i].Cond.equal(now.Cond) {
			list[i].Cond = was.Cond
		}
		a.setSmarts(l, list)
	})
	if text != "" {
		a.ctx.ToastAction(text, "元に戻す", func() { a.undoStep(step) })
	}
}

func (a *App) deleteSmart(l *Lib, id string) {
	list := l.Smarts.Peek()
	i := smartIndex(list, id)
	if i < 0 {
		return
	}
	gone := list[i]
	w := Where{Lib: l.ID, Kind: PlaceSmart, ID: id}
	here := a.where.Peek() == w
	all := Where{Lib: l.ID, Kind: PlaceAll}
	if here {
		a.choose(all)
	}
	a.setSmarts(l, slices.Delete(slices.Clone(list), i, i+1))
	step := a.undoSmarts(l, func() {
		list := l.Smarts.Peek()
		if smartIndex(list, id) >= 0 {
			return
		}
		a.setSmarts(l, slices.Insert(slices.Clone(list), min(i, len(list)), gone))
		if here && a.where.Peek() == all {
			a.choose(w)
		}
	})
	a.ctx.ToastAction("スマートフォルダ「"+gone.Name+"」を削除しました", "元に戻す", func() { a.undoStep(step) })
}

// followSmarts はスマートフォルダの条件のタグを付け替える。返す関数は、そのあと変わっていない条件を元に戻す。
func (a *App) followSmarts(l *Lib, from, to string) (back func()) {
	swap := func(next func(sm Smart) *Cond) {
		list := slices.Clone(l.Smarts.Peek())
		changed := false
		for i, sm := range list {
			if c := next(sm); c != sm.Cond {
				list[i].Cond, changed = c, true
			}
		}
		if changed {
			a.setSmarts(l, list)
		}
	}
	type change struct{ was, now *Cond }
	changes := map[string]change{}
	swap(func(sm Smart) *Cond {
		c := sm.Cond.retag(from, to)
		if c != sm.Cond {
			changes[sm.ID] = change{sm.Cond, c}
		}
		return c
	})
	draft := a.draft.Peek()
	if draft != nil {
		a.setDraft(draft.retag(from, to))
	}
	newDraft := a.draft.Peek()
	return func() {
		swap(func(sm Smart) *Cond {
			if c, ok := changes[sm.ID]; ok && sm.Cond.equal(c.now) {
				return c.was
			}
			return sm.Cond
		})
		if newDraft != nil && a.draft.Peek() == newDraft {
			a.setDraft(draft)
		}
	}
}

// smartTaken は except のほかに同じ名前のスマートフォルダがあるか。
func (l *Lib) smartTaken(name, except string) bool {
	return slices.ContainsFunc(l.Smarts.Peek(), func(sm Smart) bool { return sm.ID != except && sm.Name == name })
}

const smartTakenText = "同じ名前のスマートフォルダがすでに存在します。"

func (l *Lib) newSmartName() string {
	const base = "新しいスマートフォルダ"
	name := base
	for n := 2; l.smartTaken(name, ""); n++ {
		name = fmt.Sprintf("%s %d", base, n)
	}
	return name
}

// shownCond は一覧に今かけている絞り込みを条件にしたもの。フィルタも検索の語もなければ nil。
func (a *App) shownCond() *Cond {
	word := strings.TrimSpace(a.query.Peek())
	w := a.where.Peek()
	if c := ui.Untrack(a.condNow); c != nil {
		switch {
		case word != "":
			return c.also(wordRule(word))
		case a.draft.Peek() == nil:
			return nil
		}
		return c
	}
	f := a.filter.Peek()
	if f == nil && word == "" || !ui.Untrack(a.canFilter) {
		return nil
	}
	rules := f.rules()
	if r, ok := placeRule(w); ok && w.Kind != PlaceRecent {
		rules = append([]Rule{r}, rules...)
	}
	if word != "" {
		rules = append(rules, wordRule(word))
	}
	return &Cond{Match: opAll, Rules: rules}
}

func (a *App) newSmart() {
	l := a.lib(a.where.Peek().Lib)
	if l == nil || !l.Loaded.Peek() {
		return
	}
	if !l.smartsReady {
		a.ctx.Toast("スマートフォルダの読み込みが完了していないため、作成できません")
		return
	}
	a.dlg.smart.Set(&smartReq{lib: l.ID, name: l.newSmartName(), cond: a.shownCond()})
}

func (a *App) addSmart(l *Lib, name string, c *Cond) {
	sm := Smart{ID: rand.Text(), Name: name, Cond: c}
	a.setSmarts(l, append(slices.Clone(l.Smarts.Peek()), sm))
	a.countSmarts(l)
	a.ctx.ToastAction("スマートフォルダ「"+name+"」を作成しました", "開く", func() {
		if smartIndex(l.Smarts.Peek(), sm.ID) >= 0 {
			a.choose(Where{Lib: l.ID, Kind: PlaceSmart, ID: sm.ID})
		}
	})
}

// editSmart は id のスマートフォルダの条件のダイアログを開く。見ているスマートフォルダなら、保存していない変更も引き継ぐ。
func (a *App) editSmart(l *Lib, id string) {
	sm := ui.Untrack(func() *Smart { return l.smart(id) })
	if sm == nil {
		return
	}
	c := sm.Cond
	if a.where.Peek() == (Where{Lib: l.ID, Kind: PlaceSmart, ID: id}) {
		c = ui.Untrack(a.condNow)
	}
	a.dlg.smart.Set(&smartReq{lib: l.ID, id: id, name: sm.Name, cond: c})
}

func (a *App) editSmartHere() {
	w := a.where.Peek()
	if l := a.lib(w.Lib); l != nil && w.Kind == PlaceSmart {
		a.editSmart(l, w.ID)
	}
}

func (a *App) askSmartName(l *Lib, sm Smart) {
	a.dlg.name.Set(&nameReq{title: "スマートフォルダ名を変更", label: "スマートフォルダ名", value: sm.Name,
		check: func(name string) nameCheck {
			if l.smartTaken(name, sm.ID) {
				return nameCheck{note: smartTakenText, ok: "変更", bad: true}
			}
			return nameCheck{ok: "変更"}
		},
		run: func(name string) { a.changeSmart(l, sm.ID, "", func(sm *Smart) { sm.Name = name }) }})
}

// smartMenu はスマートフォルダの右クリックと、見ているときの上の帯のメニュー。
func (a *App) smartMenu(m *ui.Menu, l *Lib, id string) {
	sm := ui.Untrack(func() *Smart { return l.smart(id) })
	if sm == nil {
		return
	}
	w := Where{Lib: l.ID, Kind: PlaceSmart, ID: id}
	if a.where.Peek() != w {
		m.Item("開く").OnClick(func() { a.choose(w) })
		m.Separator()
	}
	m.Item("条件を編集…").OnClick(func() { a.editSmart(l, id) })
	m.Item("名前を変更…").OnClick(func() { a.askSmartName(l, *sm) })
	m.Separator()
	m.Item("削除").Danger().OnClick(func() { a.deleteSmart(l, id) })
}

// smartSection はサイドバーのスマートフォルダの段。1 つもなくても、作成のボタンのある見出しは出す。
func (a *App) smartSection(l *Lib) {
	shown := kit.Fold(sideFold(l.ID, "スマートフォルダ"))
	ids := ui.NewMemoFunc(func() []string {
		list := l.Smarts.Get()
		out := make([]string, len(list))
		for i, sm := range list {
			out[i] = sm.ID
		}
		return out
	}, slices.Equal)
	a.sectionHead("スマートフォルダ", shown, func() {
		ui.Box().Style(headButton).Label("スマートフォルダを作成").Tooltip("スマートフォルダを作成").OnClick(a.newSmart).
			Children(func() { ui.Icon(icPlus).Style(s.FontSize(13)) })
	})
	ui.Show(shown, func() {
		ui.Column().Style(foldIn).Children(func() {
			ui.List(ids.Get, func(id string) string { return id }, func(id string, _ ui.ListRow) { a.smartRow(l, id) }).
				Reorder(func(rows []int, to int) { a.setSmarts(l, ui.MoveItems(l.Smarts.Peek(), rows, to)) }).
				MoveAnimation(moveLift)
		})
	})
}

func (a *App) smartRow(l *Lib, id string) {
	w := Where{Lib: l.ID, Kind: PlaceSmart, ID: id}
	on := func() bool { return a.where.Get() == w }
	// 消えていくあいだは最後の名前のまま出す
	last := ""
	name := func() string {
		if sm := l.smart(id); sm != nil {
			last = sm.Name
		}
		return last
	}
	ui.Row().Style(sideRow, popIn, s.When(on, sideRowOn)).Label(name).
		OnClick(func() { a.choose(w) }).
		ContextMenu(a.placeMenu(w)).
		Children(func() {
			ui.Icon(icSmart).Style(sideIcon, faceMotion, s.When(on, s.TextColor(cAccentInk)))
			ui.Text(name).Style(s.Grow(1), oneLine)
			ui.Text(func() string { return countText(l.SmartN.Get()[id]) }).Style(sideCount).ContentTransition(rollText)
		})
}
