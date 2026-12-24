package main

import (
	"cmp"
	"maps"
	"slices"
	"strings"
	"time"

	s "github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"

	"github.com/4OF-fof/patchouli/sdk/kit"
)

// smartReq はスマートフォルダの条件のダイアログ。id が空なら新しく作る。cond が nil なら空の条件から始める。
type smartReq struct {
	lib, id, name string
	cond          *Cond
}

var matches = []string{opAll, opAny}

// ruleDraft は編集中の条件の 1 行。検索の語の行は values の代わりに word を使う。
type ruleDraft struct {
	field, op, word *ui.Signal[string]
	values          *ui.Signal[[]string]
}

func newRuleDraft(r Rule) *ruleDraft {
	word, values := "", r.Values
	if r.Field == fieldWord {
		word, values = strings.Join(values, " "), nil
	}
	return &ruleDraft{
		field:  ui.NewSignal(cmp.Or(r.Field, fieldTag)),
		op:     ui.NewSignal(cmp.Or(r.Op, opAny)),
		word:   ui.NewSignal(word),
		values: ui.NewSignalFunc(values, slices.Equal),
	}
}

func (d *ruleDraft) isWord() bool { return d.field.Get() == fieldWord }

func (d *ruleDraft) rule() Rule {
	r := Rule{Field: d.field.Get(), Op: d.op.Get(), Values: d.values.Get()}
	if w := strings.TrimSpace(d.word.Get()); w != "" && d.isWord() {
		r.Values = []string{w}
	}
	return r
}

// setField は比べる対象を変える。値は引き継がない。
func (d *ruleDraft) setField(field string) {
	if d.field.Peek() == field {
		return
	}
	d.values.Set(nil)
	d.word.Set("")
	d.field.Set(field)
	if !slices.Contains(opsOf(field), d.op.Peek()) {
		d.op.Set(opAny)
	}
}

// entryDraft は編集中の条件の行か、行をまとめた条件グループ。rule が nil ならグループ。match は matches の番号。
type entryDraft struct {
	rule  *ruleDraft
	match *ui.Signal[int]
	rules *ui.Signal[[]*ruleDraft]
}

func newEntryDraft(r Rule) *entryDraft {
	if !r.group() {
		return &entryDraft{rule: newRuleDraft(r)}
	}
	rules := make([]*ruleDraft, len(r.Rules))
	for i, in := range r.Rules {
		rules[i] = newRuleDraft(in)
	}
	return &entryDraft{match: ui.NewSignal(slices.Index(matches, r.Match)), rules: ui.NewSignalFunc(rules, slices.Equal)}
}

type condDraft struct {
	match   *ui.Signal[int]
	entries *ui.Signal[[]*entryDraft]
}

func newCondDraft(c *Cond) *condDraft {
	if c == nil {
		c = &Cond{Match: opAll}
	}
	var entries []*entryDraft
	for _, r := range pruned(c.Rules) {
		entries = append(entries, newEntryDraft(r))
	}
	if len(entries) == 0 {
		entries = append(entries, newEntryDraft(Rule{}))
	}
	return &condDraft{
		match:   ui.NewSignal(max(slices.Index(matches, c.Match), 0)),
		entries: ui.NewSignalFunc(entries, slices.Equal),
	}
}

func (d *condDraft) cond() *Cond {
	var rules []Rule
	for _, e := range d.entries.Get() {
		if e.rule != nil {
			rules = append(rules, e.rule.rule())
			continue
		}
		g := Rule{Match: matches[e.match.Get()]}
		for _, r := range e.rules.Get() {
			g.Rules = append(g.Rules, r.rule())
		}
		rules = append(rules, g)
	}
	return &Cond{Match: matches[d.match.Get()], Rules: pruned(rules)}
}

// pluginFields はプラグインの段ごとの、値と当てはまる項目の数。
type pluginFields map[string]map[string]int

func (a *App) loadPluginFields(lib string, out *ui.Signal[pluginFields]) {
	go func() {
		var found map[string][]struct {
			Plugin string `json:"plugin"`
			Label  string `json:"label"`
			Value  string `json:"value"`
		}
		if a.call("items.filters", map[string]any{"library": lib}, &found) != nil {
			return
		}
		fields := pluginFields{}
		for _, values := range found {
			seen := map[[2]string]bool{}
			for _, v := range values {
				field := v.Plugin + ":" + v.Label
				if at := [2]string{field, v.Value}; !seen[at] {
					seen[at] = true
					if fields[field] == nil {
						fields[field] = map[string]int{}
					}
					fields[field][v.Value]++
				}
			}
		}
		a.post(func() { out.Set(fields) })
	}()
}

var (
	selectBox = s.Of(rowC, s.Height(hControl), s.NoShrink(true), s.Gap(4), s.Padding(0, 6, 0, 10), s.Radius(rMd), s.FontSize(fsControl),
		s.BorderWidth(1), s.BorderColor(cLineStrong), s.TextColor(cInk), pressFace)
	ruleRow   = s.Of(s.Direction(s.Horizontal), s.Align(s.Start), s.NoShrink(true), s.Gap(6), foldIn)
	valuesBox = s.Of(factChips, s.Grow(1), s.Basis(0), s.MinWidth(0), s.MinHeight(hControl), s.Padding(2, 0))
	groupBox  = s.Of(s.NoShrink(true), s.Gap(8), s.Padding(10), s.Radius(rMd), s.BorderWidth(1), s.BorderColor(cLine), foldIn)
	matchRow  = s.Of(rowC, s.NoShrink(true), s.Gap(8), s.FontSize(fsControl), s.TextColor(cInk2))
)

const condListH = 300

// selectMenu は押すとメニューから 1 つ選ぶ欄。
func selectMenu(label string, width float32, text func() string, build func(m *ui.Menu)) {
	btn := ui.Row().Style(selectBox, s.Width(width)).Label(func() string { return label + "：" + text() })
	open := dropMenu(btn, ui.SideBottom, s.Start, build)
	btn.Style(s.When(open.Get, s.BorderColor(cAccent))).Children(func() {
		ui.Text(text).Style(s.Grow(1), s.MinWidth(0), oneLine)
		ui.Icon(icChevD).Style(s.FontSize(11), s.NoShrink(true))
	})
}

func addButton(label string, fn func()) {
	ui.Row().Style(addChip).Label(label).OnClick(fn).Children(func() {
		ui.Icon(icPlus).Style(s.FontSize(11))
		ui.Text(label)
	})
}

func removeButton(label string, fn func()) {
	ui.Box().Style(iconButton).Label(label).Tooltip(label).OnClick(fn).Children(func() { ui.Icon(icClose).Style(s.FontSize(13)) })
}

func matchSwitch(match *ui.Signal[int]) {
	ui.Text("次の")
	kit.Segmented(match, matchLabel(opAll), matchLabel(opAny)).Label("条件の一致方法")
	ui.Text("に一致")
}

// condEditor は条件のダイアログの、条件の行を並べる部分。
type condEditor struct {
	a       *App
	l       *Lib
	plugins *ui.Signal[pluginFields]
	// save はダイアログの内容を保存して閉じる
	save func()
}

func (a *App) smartDialog(r *smartReq, panel ui.Element) {
	l := a.lib(r.lib)
	if l == nil {
		return
	}
	title := "スマートフォルダの条件を編集"
	if r.id == "" {
		title = "スマートフォルダを作成"
	}
	panel.Label(title).Style(dlgPanel, s.Width(640), s.MaxWidth(640))
	name := ui.NewSignal(r.name)
	d := newCondDraft(r.cond)
	now := ui.NewMemoFunc(d.cond, (*Cond).equal)
	taken := func() bool { return l.smartTaken(strings.TrimSpace(name.Get()), r.id) }
	bad := func() bool { return strings.TrimSpace(name.Get()) == "" || taken() || !now.Get().narrows() }
	close := func() { a.dlg.smart.Set(nil) }
	run := func() {
		if ui.Untrack(bad) {
			return
		}
		close()
		a.saveSmart(l, r.id, strings.TrimSpace(name.Peek()), ui.Untrack(d.cond))
	}
	e := &condEditor{a: a, l: l, plugins: ui.NewSignalFunc[pluginFields](nil, nil), save: run}
	a.loadPluginFields(l.ID, e.plugins)

	ui.Text(title).Style(dlgTitle)
	ui.Column().Style(s.Gap(6)).Children(func() {
		ui.Text("名前").Style(dlgLabel)
		in := ui.TextInput(name).OnSubmit(run)
		in.Label("名前").Style(s.Height(hControl), s.FontSize(fsControl))
		if r.id == "" {
			in.SetTextSelection(0, len([]rune(r.name)))
			in.Focus()
		}
	})
	ui.Show(taken, func() {
		ui.Text(smartTakenText).Style(s.FontSize(fsMeta), s.TextColor(cMuted), s.LineHeight(1.6), foldIn)
	})
	ui.Row().Style(matchRow).Children(func() { matchSwitch(d.match) })
	ui.ScrollView().Style(s.MaxHeight(condListH), s.Margin(0, -padDialog, 0, 0)).Children(func() {
		ui.Column().Style(s.Gap(8), s.Padding(0, padDialog, 0, 0)).Children(func() {
			ui.For(d.entries.Get, func(en *entryDraft) *entryDraft { return en }, func(en *entryDraft) {
				remove := func() {
					d.entries.Set(slices.DeleteFunc(slices.Clone(d.entries.Peek()), func(o *entryDraft) bool { return o == en }))
				}
				if en.rule != nil {
					e.rule(en.rule, remove)
					return
				}
				e.group(en, remove)
			})
		})
	})
	ui.Row().Style(rowC, s.NoShrink(true), s.Gap(6)).Children(func() {
		add := func(r Rule) { d.entries.Set(append(slices.Clone(d.entries.Peek()), newEntryDraft(r))) }
		addButton("条件を追加", func() { add(Rule{}) })
		addButton("条件グループを追加", func() { add(Rule{Match: opAny, Rules: []Rule{{}}}) })
	})
	ui.Row().Style(dlgFoot).Children(func() {
		ui.Text(a.condCount(l, now)).Style(s.Grow(1), s.FontSize(fsControl), s.TextColor(cMuted))
		ui.Button("キャンセル").OnClick(close)
		ui.PrimaryButton("保存").Disabled(bad).OnClick(run)
	})
}

// saveSmart は条件のダイアログの内容を保存する。id が空なら新しく作る。
func (a *App) saveSmart(l *Lib, id, name string, c *Cond) {
	if id == "" {
		a.addSmart(l, name, c)
		return
	}
	a.changeSmart(l, id, "スマートフォルダ「"+name+"」を変更しました", func(sm *Smart) {
		sm.Name = name
		if !sm.Cond.equal(c) {
			sm.Cond = c
		}
	})
	if a.where.Peek() == (Where{Lib: l.ID, Kind: PlaceSmart, ID: id}) {
		a.draft.Set(nil)
	}
}

// condCount は編集中の条件に当てはまる項目の数の文。続けて変えているあいだは数えない。
func (a *App) condCount(l *Lib, now *ui.Memo[*Cond]) func() string {
	count := ui.NewSignal(-1)
	asked := 0
	ui.OnCleanup(func() { asked++ })
	look := func(c *Cond) {
		asked++
		n := asked
		if !c.narrows() {
			count.Set(-1)
			return
		}
		a.ctx.After(200*time.Millisecond, func() {
			if n != asked {
				return
			}
			go func() {
				ids, err := a.matchCond(l.ID, c, "")
				a.post(func() {
					switch {
					case n != asked:
					case err != nil:
						count.Set(-1)
					default:
						count.Set(len(ids))
					}
				})
			}()
		})
	}
	ui.WatchFunc(now.Get, func(c, _ *Cond) { look(c) }, (*Cond).equal)
	return func() string {
		if n := count.Get(); n >= 0 {
			return "一致する項目：" + numberText(n) + " 件"
		}
		return ""
	}
}

func (e *condEditor) group(g *entryDraft, remove func()) {
	ui.Column().Style(groupBox).Label("条件グループ").Children(func() {
		ui.Row().Style(matchRow).Children(func() {
			matchSwitch(g.match)
			ui.Box().Style(s.Grow(1))
			removeButton("条件グループを削除", remove)
		})
		ui.For(g.rules.Get, func(r *ruleDraft) *ruleDraft { return r }, func(r *ruleDraft) {
			e.rule(r, func() {
				rest := slices.DeleteFunc(slices.Clone(g.rules.Peek()), func(o *ruleDraft) bool { return o == r })
				if len(rest) == 0 {
					remove()
					return
				}
				g.rules.Set(rest)
			})
		})
		ui.Row().Style(rowC).Children(func() {
			addButton("条件を追加", func() { g.rules.Set(append(slices.Clone(g.rules.Peek()), newRuleDraft(Rule{}))) })
		})
	})
}

func (e *condEditor) rule(d *ruleDraft, remove func()) {
	picked := false
	ui.Row().Style(ruleRow).Children(func() {
		selectMenu("対象", 124, func() string { return fieldLabel(d.field.Get()) }, func(m *ui.Menu) { e.fieldMenu(m, d) })
		selectMenu("比較方法", 148, func() string { return opLabel(d.field.Get(), d.op.Get()) }, func(m *ui.Menu) {
			field := d.field.Peek()
			for _, op := range opsOf(field) {
				m.Item(opLabel(field, op)).Radio(d.op.Peek() == op).OnClick(func() { d.op.Set(op) })
			}
		})
		ui.Show(d.isWord, func() {
			in := ui.TextInput(d.word).OnSubmit(e.save)
			in.Label("キーワード").Style(s.Grow(1), s.Basis(0), s.MinWidth(0), s.Height(hControl), s.FontSize(fsControl))
			// 対象を検索の語に変えたときだけ、続けて入力できるようにする
			if picked {
				in.Focus()
			}
		}, func() {
			picked = true
			e.values(d)
		})
		removeButton("条件を削除", remove)
	})
}

// fieldMenu は比べる対象のメニュー。プラグインの段は、値を持つ項目がライブラリにあるものを出す。
func (e *condEditor) fieldMenu(m *ui.Menu, d *ruleDraft) {
	now := d.field.Peek()
	item := func(field string) *ui.MenuItem {
		return m.Item(fieldLabel(field)).Radio(field == now).OnClick(func() { d.setField(field) })
	}
	for _, f := range coreFields {
		item(f)
	}
	fields := slices.Collect(maps.Keys(e.plugins.Peek()))
	if strings.Contains(now, ":") && !slices.Contains(fields, now) {
		fields = append(fields, now)
	}
	if len(fields) == 0 {
		return
	}
	slices.SortFunc(fields, func(p, q string) int {
		return cmp.Or(cmp.Compare(fieldLabel(p), fieldLabel(q)), cmp.Compare(p, q))
	})
	m.Separator()
	for _, f := range fields {
		it := item(f)
		if slices.ContainsFunc(fields, func(o string) bool { return o != f && fieldLabel(o) == fieldLabel(f) }) {
			plugin, _, _ := strings.Cut(f, ":")
			it.Trailing(plugin)
		}
	}
}

// values は行の値の札と、候補から選んで足すボタン。
func (e *condEditor) values(d *ruleDraft) {
	open := ui.NewSignal(false)
	pick := func(v string) {
		d.values.Set(toggled(d.field.Peek(), d.values.Peek(), v, byFolderID(e.l.Folders.Peek())))
	}
	box := ui.Row().Style(valuesBox).Label("値")
	box.Children(func() {
		ui.For(d.values.Get, func(v string) string { return v }, func(v string) {
			face := aliasChip
			field := d.field.Peek()
			switch field {
			case fieldTag:
				face = tagChip
			case fieldFolder:
				face = folderChip
			}
			label := func() string { return valueLabel(field, v, byFolderID(e.l.Folders.Get())) }
			ui.Row().Style(face, popIn, s.Gap(2), s.Padding(0, 4, 0, 8), s.MaxWidth(s.Percent(100))).Children(func() {
				ui.Text(label).Style(s.MinWidth(0), s.Shrink(1), oneLine)
				ui.Box().Style(chipX).Label(func() string { return "「" + label() + "」を削除" }).OnClick(func() { pick(v) }).
					Children(func() { ui.Icon(icClose).Style(s.FontSize(10)) })
			})
		})
		addButton("追加", func() { open.Set(!open.Peek()) })
	})
	ui.Popover(box, open, func(panel ui.Element) {
		field := d.field.Peek()
		panel.Label(fieldLabel(field)).Style(s.Width(280), s.Padding(padPanel), s.Gap(6), popupIn(ui.SideBottom))
		e.a.valueList(valueList{
			field: field, key: "smart", lib: e.l, nodes: e.nodes(field, d.values.Peek()), chosen: d.values.Get, pick: pick,
		})
	}, ui.Placement{Side: ui.SideBottom, Align: s.Start, Offset: 6})
}

// nodes は field の値の候補。ライブラリのすべての項目から数える。
func (e *condEditor) nodes(field string, chosen []string) func() []treeNode {
	var fixed []treeNode
	for _, v := range fixedValues(field) {
		fixed = append(fixed, treeNode{value: v[0], up: treeTop, label: v[1], path: v[1], n: -1})
	}
	if x, ok := facetOf(field); ok {
		fixed = e.l.facetNodes(x, slices.Collect(maps.Keys(e.l.items)), chosen, "")
	}
	if fixed != nil || !strings.Contains(field, ":") {
		return func() []treeNode { return fixed }
	}
	return func() []treeNode {
		counts := maps.Clone(e.plugins.Get()[field])
		if counts == nil {
			counts = map[string]int{}
		}
		for _, v := range chosen {
			counts[v] += 0
		}
		out := make([]treeNode, 0, len(counts))
		for v, n := range counts {
			out = append(out, treeNode{value: v, up: treeTop, label: v, path: v, n: n})
		}
		sortNodes(out)
		return out
	}
}
