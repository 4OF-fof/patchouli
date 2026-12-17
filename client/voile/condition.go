package main

import (
	"slices"
	"strings"
)

// 比べ方と、条件どうしの重ね方。値はコアの条件と同じ
const (
	opAny  = "any"
	opAll  = "all"
	opNone = "none"
)

// 条件の段の名前。プラグインの段は「<プラグイン ID>:<行の見出し>」
const (
	fieldWord   = "word"
	fieldKind   = "kind"
	fieldTag    = "tag"
	fieldFolder = "folder"
	fieldAge    = "age"
	fieldState  = "state"
)

const (
	stateUnsorted = "unsorted"
	stateDup      = "dup"
)

// Rule はコアの条件の 1 行。条件グループでは Match と Rules だけを使い、グループの中にグループは入らない。
type Rule struct {
	Field  string   `json:"field,omitempty"`
	Op     string   `json:"op,omitempty"`
	Values []string `json:"values,omitempty"`
	Match  string   `json:"match,omitempty"`
	Rules  []Rule   `json:"rules,omitempty"`
}

func (r Rule) group() bool { return r.Match != "" }

// wordRule は検索の語 word に当たる行。
func wordRule(word string) Rule {
	return Rule{Field: fieldWord, Op: opAny, Values: []string{word}}
}

// Cond はスマートフォルダの条件。書き換えずに作り直す。
type Cond struct {
	Match string `json:"match"`
	Rules []Rule `json:"rules"`
}

// pruned は値のない行と、行のないグループを除いた行。
func pruned(rules []Rule) []Rule {
	var out []Rule
	for _, r := range rules {
		if r.group() {
			r.Rules = pruned(r.Rules)
			if len(r.Rules) == 0 {
				continue
			}
		} else if len(r.Values) == 0 {
			continue
		}
		out = append(out, r)
	}
	return out
}

// narrows は項目を絞り込む条件か。
func (c *Cond) narrows() bool { return len(pruned(c.Rules)) > 0 }

// condParts は条件を、フィルタの札で表せる filter と、ほかの行 rest に分けたもの。
// fixed なら全体がグループを含む「いずれか」で、札の条件を足すとグループが 2 重になるので、札では変えられない。
type condParts struct {
	filter *Filter
	rest   []Rule
	fixed  bool
}

func (c *Cond) parts() condParts {
	rules := pruned(c.Rules)
	if c.Match == opAny && len(rules) > 1 {
		return condParts{rest: []Rule{{Match: opAny, Rules: rules}}, fixed: slices.ContainsFunc(rules, Rule.group)}
	}
	p := condParts{filter: &Filter{}}
	for _, r := range rules {
		if len(r.Rules) == 1 {
			r = r.Rules[0]
		}
		if !p.filter.take(r) {
			p.rest = append(p.rest, r)
		}
	}
	p.filter = p.filter.orNil()
	return p
}

// with は札の条件を f に差し替えた条件を作る。
func (c *Cond) with(f *Filter) *Cond { return c.join(f, c.parts().rest) }

// without は札で表せない i 番目の行を除いた条件を作る。
func (c *Cond) without(i int) *Cond {
	p := c.parts()
	return c.join(p.filter, slices.Delete(slices.Clone(p.rest), i, i+1))
}

func (c *Cond) join(f *Filter, rest []Rule) *Cond {
	return &Cond{Match: opAll, Rules: append(f.rules(), rest...)}
}

// also は c と r の両方に当てはまる条件を作る。
// グループを含む「いずれか」はグループに入れられないので、行ごとに r を重ねた「すべて」のグループにする。
func (c *Cond) also(r Rule) *Cond {
	p := c.parts()
	if !p.fixed {
		return c.join(p.filter, append(slices.Clone(p.rest), r))
	}
	var rules []Rule
	for _, e := range pruned(c.Rules) {
		each := [][]Rule{{e}}
		switch e.Match {
		case opAll:
			each = [][]Rule{e.Rules}
		case opAny:
			each = slices.Collect(slices.Chunk(e.Rules, 1))
		}
		for _, in := range each {
			rules = append(rules, Rule{Match: opAll, Rules: append(slices.Clone(in), r)})
		}
	}
	return &Cond{Match: opAny, Rules: rules}
}

// equal は同じ項目を集める条件か。値の並びの違いは見ない。
func (c *Cond) equal(o *Cond) bool {
	p, q := c.parts(), o.parts()
	return p.filter.equal(q.filter) && equalRules(p.rest, q.rest)
}

func equalRules(p, q []Rule) bool {
	return slices.EqualFunc(p, q, func(x, y Rule) bool {
		return x.Field == y.Field && x.Op == y.Op && x.Match == y.Match && sameValues(x.Values, y.Values) && equalRules(x.Rules, y.Rules)
	})
}

func sameValues(p, q []string) bool {
	return len(p) == len(q) && !slices.ContainsFunc(p, func(v string) bool { return !slices.Contains(q, v) })
}

// core はコアの条件の形。
func (c *Cond) core() map[string]any { return conditionMap(c.Match, c.Rules) }

func conditionMap(match string, rules []Rule) map[string]any {
	if rules == nil {
		rules = []Rule{}
	}
	return map[string]any{"name": "", "match": match, "rules": rules}
}

// retag は条件のタグを付け替える。変わらなければ c をそのまま返す。
// to が空（タグの削除）のとき、値を除くと当てはまる項目が増える行には、どの項目にも付いていないタグとして残す。
func (c *Cond) retag(from, to string) *Cond {
	changed := false
	var walk func(rules []Rule) []Rule
	walk = func(rules []Rule) []Rule {
		out := slices.Clone(rules)
		for i, r := range out {
			if r.group() {
				out[i].Rules = walk(r.Rules)
				continue
			}
			if r.Field != fieldTag || !slices.ContainsFunc(r.Values, func(t string) bool { return inTag(from, t) }) {
				continue
			}
			values := retagged(r.Values, from, to)
			if to == "" && (r.Op == opAll || r.Op == opAny && len(values) == 0) {
				continue
			}
			changed = true
			out[i].Values = values
		}
		return out
	}
	rules := walk(c.Rules)
	if !changed {
		return c
	}
	return &Cond{Match: c.Match, Rules: pruned(rules)}
}

// coreFields はプラグインに関係なく使える段。
var coreFields = []string{fieldWord, fieldKind, fieldTag, fieldFolder, fieldAge, fieldState}

func fieldLabel(field string) string {
	switch field {
	case fieldWord:
		return "キーワード"
	case fieldKind:
		return "種類"
	case fieldTag:
		return "タグ"
	case fieldFolder:
		return "フォルダ"
	case fieldAge:
		return "更新日"
	case fieldState:
		return "状態"
	}
	_, label, _ := strings.Cut(field, ":")
	return label
}

// opsOf は field で選べる比べ方。「すべて」は、1 つの項目が複数の値を持てる段だけで選べる。検索の語は 1 行に 1 つなので選べない。
func opsOf(field string) []string {
	switch field {
	case fieldWord, fieldKind, fieldFolder, fieldAge:
		return []string{opAny, opNone}
	}
	return []string{opAny, opAll, opNone}
}

func opLabel(field, op string) string {
	many := slices.Contains(opsOf(field), opAll)
	switch {
	case field == fieldWord && op == opNone:
		return "含まない"
	case field == fieldWord:
		return "含む"
	case op == opAll:
		return "すべてを含む"
	case op == opNone && many:
		return "いずれも含まない"
	case op == opNone:
		return "いずれでもない"
	case many:
		return "いずれかを含む"
	}
	return "いずれか"
}

func matchLabel(match string) string {
	if match == opAny {
		return "いずれか"
	}
	return "すべて"
}

// fixedValues はコアが値を決めている段の値と名前。
func fixedValues(field string) [][2]string {
	switch field {
	case fieldAge:
		return [][2]string{{"week", "今週"}, {"month", "今月"}, {"older", "それ以前"}}
	case fieldState:
		return [][2]string{{stateUnsorted, "未整理"}, {stateDup, "重複あり"}}
	}
	return nil
}

func valueLabel(field, value string, folders map[string]Folder) string {
	for _, v := range fixedValues(field) {
		if v[0] == value {
			return v[1]
		}
	}
	if x, ok := facetOf(field); ok {
		n := facetNode(x, value, folders)
		if x == facetTag {
			return n.path
		}
		return n.label
	}
	return value
}

// ruleText は行の要約。
func ruleText(r Rule, folders map[string]Folder) string {
	if r.group() {
		parts := make([]string, len(r.Rules))
		for i, in := range r.Rules {
			parts[i] = ruleText(in, folders)
			if in.group() {
				parts[i] = "（" + parts[i] + "）"
			}
		}
		if r.Match == opAny {
			return strings.Join(parts, " または ")
		}
		return strings.Join(parts, " かつ ")
	}
	names := make([]string, len(r.Values))
	for i, v := range r.Values {
		names[i] = valueLabel(r.Field, v, folders)
	}
	text := fieldLabel(r.Field) + "：" + strings.Join(names, "・")
	switch {
	case r.Op == opNone:
		text += " 以外"
	case r.Op == opAll && len(names) > 1:
		text += "（すべて）"
	}
	return text
}
