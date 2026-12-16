//! 一覧の絞り込みの条件。

use std::fmt;

use indexmap::{IndexMap, IndexSet};
use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::Value;

use crate::library::Item;
use crate::search::fold;
use crate::tag::has_tag;

/// 段。JSON では「kind」のような本体の段の名前か、「<プラグイン ID>:<行の見出し>」。
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Field {
    Kind,
    Tag,
    Folder,
    Age,
    State,
    /// 検索の語。値は検索バーと同じ書き方の語で、当たりはアプリの検索が決める。
    Word,
    /// プラグインが details と inspect の詳細欄の行に付けた値の段。
    Plugin {
        plugin: String,
        label: String,
    },
}

/// 本体が値を決める段。
pub const FIELDS: [Field; 5] = [
    Field::Kind,
    Field::Tag,
    Field::Folder,
    Field::Age,
    Field::State,
];

impl Field {
    pub fn plugin(plugin: &str, label: &str) -> Field {
        Field::Plugin {
            plugin: plugin.to_owned(),
            label: label.to_owned(),
        }
    }

    /// 段の名前から読む。プラグイン ID に「:」は使えないため、最初の「:」の前をプラグイン ID とする。
    pub fn parse(s: &str) -> Option<Field> {
        if let Some((plugin, label)) = s.split_once(':') {
            return (!plugin.is_empty()).then(|| Field::plugin(plugin, label));
        }
        match s {
            "kind" => Some(Field::Kind),
            "tag" => Some(Field::Tag),
            "folder" => Some(Field::Folder),
            "age" => Some(Field::Age),
            "state" => Some(Field::State),
            "word" => Some(Field::Word),
            _ => None,
        }
    }

    pub fn is_plugin(&self) -> bool {
        matches!(self, Field::Plugin { .. })
    }

    /// 1 つの項目が複数の値を持てる段。「すべて」を選べる。
    pub fn multi_valued(&self) -> bool {
        matches!(
            self,
            Field::Tag | Field::State | Field::Word | Field::Plugin { .. }
        )
    }

    /// 段で選べる比べ方。
    pub fn ops(&self) -> &'static [Op] {
        if self.multi_valued() {
            &[Op::Any, Op::All, Op::None]
        } else {
            &[Op::Any, Op::None]
        }
    }
}

impl fmt::Display for Field {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Field::Kind => f.write_str("kind"),
            Field::Tag => f.write_str("tag"),
            Field::Folder => f.write_str("folder"),
            Field::Age => f.write_str("age"),
            Field::State => f.write_str("state"),
            Field::Word => f.write_str("word"),
            Field::Plugin { plugin, label } => write!(f, "{plugin}:{label}"),
        }
    }
}

impl Serialize for Field {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.collect_str(self)
    }
}

impl<'de> Deserialize<'de> for Field {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let s = String::deserialize(d)?;
        Field::parse(&s).ok_or_else(|| D::Error::custom(format!("段の名前ではない: {s}")))
    }
}

/// any はいずれか、all はすべて、none はいずれでもない。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Op {
    Any,
    All,
    None,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Match {
    #[default]
    All,
    Any,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rule {
    pub field: Field,
    pub op: Op,
    pub values: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RuleGroup {
    pub r#match: Match,
    pub rules: Vec<Rule>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Entry {
    Group(RuleGroup),
    Rule(Rule),
}

/// 一覧の絞り込みの条件。name は全体にかかり、rules は match で組み合わせる。まとまりの入れ子は 1 段まで。
/// JSON から読むときは condition_of と同じく、形の合わない行を捨てる。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Condition {
    pub name: String,
    pub r#match: Match,
    pub rules: Vec<Entry>,
}

impl<'de> Deserialize<'de> for Condition {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        Ok(condition_of(&Value::deserialize(d)?))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Age {
    Week,
    Month,
    Older,
}

/// unsorted は未分類、dup は重複あり。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum State {
    Unsorted,
    Dup,
}

pub const AGES: [Age; 3] = [Age::Week, Age::Month, Age::Older];

pub const STATES: [State; 2] = [State::Unsorted, State::Dup];

impl Age {
    pub fn as_str(self) -> &'static str {
        match self {
            Age::Week => "week",
            Age::Month => "month",
            Age::Older => "older",
        }
    }
}

impl State {
    pub fn as_str(self) -> &'static str {
        match self {
            State::Unsorted => "unsorted",
            State::Dup => "dup",
        }
    }
}

/// 今日の日付のうち、規則が使うもの。時計と時間帯はアプリが持つので、アプリが入れる。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Today {
    /// 曜日。日曜が 0、土曜が 6。
    pub weekday: u32,
    /// 月の何日か。1 から数える。
    pub day: u32,
}

/// 項目の種類と重複の見分け方。種類は形式の名前で、プラグインから決まる。
pub trait Facts {
    fn kind_of(&self, it: &Item) -> String;
    fn is_dup(&self, it: &Item) -> bool;
    /// 項目のフォルダと、その外側のフォルダの ID。ライブラリの直下なら空。
    fn folders_of(&self, it: &Item) -> Vec<String>;
    /// 項目がプラグインの段で持つ値。
    fn plugin_values(&self, it: &Item, plugin: &str, label: &str) -> Vec<String>;
    /// 項目が検索の語に当たるか。
    fn has_word(&self, it: &Item, word: &str) -> bool;
}

/// フォルダにもタグにも入っていない。
fn unsorted(it: &Item) -> bool {
    !it.in_folder() && it.tags.is_empty()
}

pub fn states_of(it: &Item, is_dup: bool) -> Vec<State> {
    let mut out = Vec::new();
    if unsorted(it) {
        out.push(State::Unsorted);
    }
    if is_dup {
        out.push(State::Dup);
    }
    out
}

/// 週は月曜から数える。
pub fn age_of(it: &Item, today: Today) -> Age {
    if it.moved <= (today.weekday + 6) % 7 {
        Age::Week
    } else if it.moved < today.day {
        Age::Month
    } else {
        Age::Older
    }
}

/// 項目がその段で持つ値。タグは付いているものだけで、上の階層は含めない。検索の語は値を並べられないので空。
pub fn values_of(f: &Field, it: &Item, facts: &(impl Facts + ?Sized), today: Today) -> Vec<String> {
    match f {
        Field::Plugin { plugin, label } => facts.plugin_values(it, plugin, label),
        Field::Kind => vec![facts.kind_of(it)],
        Field::Tag => it.tags.clone(),
        Field::Folder if it.in_folder() => facts.folders_of(it),
        Field::Folder => vec![String::new()],
        Field::Age => vec![age_of(it, today).as_str().to_owned()],
        Field::State => states_of(it, facts.is_dup(it))
            .into_iter()
            .map(|s| s.as_str().to_owned())
            .collect(),
        Field::Word => Vec::new(),
    }
}

fn has_value(f: &Field, v: &str, it: &Item, facts: &(impl Facts + ?Sized), today: Today) -> bool {
    match f {
        Field::Tag => has_tag(&it.tags, v),
        Field::Kind => facts.kind_of(it) == v,
        Field::Age => age_of(it, today).as_str() == v,
        Field::State => match v {
            "unsorted" => unsorted(it),
            "dup" => facts.is_dup(it),
            _ => false,
        },
        Field::Word => facts.has_word(it, v),
        _ => values_of(f, it, facts, today).iter().any(|x| x == v),
    }
}

/// 条件に出てくる検索の語。
pub fn words_in(c: &Condition) -> IndexSet<&str> {
    c.rules
        .iter()
        .flat_map(|e| match e {
            Entry::Rule(r) => std::slice::from_ref(r),
            Entry::Group(g) => g.rules.as_slice(),
        })
        .filter(|r| r.field == Field::Word)
        .flat_map(|r| r.values.iter().map(String::as_str))
        .collect()
}

/// 値のない行と、行のないまとまりを除く。
pub fn pruned(c: &Condition) -> Condition {
    let rules = c
        .rules
        .iter()
        .filter_map(|e| match e {
            Entry::Rule(r) => (!r.values.is_empty()).then(|| e.clone()),
            Entry::Group(g) => {
                let rules: Vec<Rule> = g
                    .rules
                    .iter()
                    .filter(|r| !r.values.is_empty())
                    .cloned()
                    .collect();
                (!rules.is_empty()).then_some(Entry::Group(RuleGroup {
                    r#match: g.r#match,
                    rules,
                }))
            }
        })
        .collect();
    Condition {
        name: c.name.clone(),
        r#match: c.r#match,
        rules,
    }
}

/// 項目を絞り込む条件か。
pub fn narrowing(c: &Condition) -> bool {
    !c.name.trim().is_empty()
        || c.rules.iter().any(|e| match e {
            Entry::Rule(r) => !r.values.is_empty(),
            Entry::Group(g) => g.rules.iter().any(|r| !r.values.is_empty()),
        })
}

/// 条件に当たるかを見る関数。
pub fn matcher<'a, F: Facts + ?Sized>(
    c: &Condition,
    facts: &'a F,
    today: Today,
) -> impl Fn(&Item) -> bool + use<'a, F> {
    let q = fold(c.name.trim());
    let Condition { r#match, rules, .. } = pruned(c);
    move |it: &Item| {
        if !q.is_empty() && !fold(&it.name).contains(&q) {
            return false;
        }
        let has = |f: &Field, v: &String| has_value(f, v, it, facts, today);
        let rule = |r: &Rule| match r.op {
            Op::All => r.values.iter().all(|v| has(&r.field, v)),
            op => r.values.iter().any(|v| has(&r.field, v)) == (op == Op::Any),
        };
        let entry = |e: &Entry| match e {
            Entry::Group(g) => match g.r#match {
                Match::All => g.rules.iter().all(rule),
                Match::Any => g.rules.iter().any(rule),
            },
            Entry::Rule(r) => rule(r),
        };
        match r#match {
            Match::All => rules.iter().all(entry),
            Match::Any => rules.is_empty() || rules.iter().any(entry),
        }
    }
}

/// 普段の絞り込みの列の形。段ごとに選んだ値。選んでいない段はないか空。
pub type Simple = IndexMap<Field, Vec<String>>;

/// s で段 f に選んだ値。
pub fn picked_in<'a>(s: &'a Simple, f: &Field) -> &'a [String] {
    s.get(f).map_or(&[], Vec::as_slice)
}

/// s で値を選んでいる段。本体の段、プラグインの段の順。
pub fn fields_in(s: &Simple) -> Vec<Field> {
    FIELDS
        .iter()
        .cloned()
        .chain(s.keys().filter(|f| f.is_plugin()).cloned())
        .collect()
}

/// 普段の列で表せるなら、その形にする。全体が「すべて」で、段ごとに「いずれか」の行が 1 つまでのとき表せる。
/// 行が 1 つのまとまりと、値が 1 つの「すべて」は、同じ意味の行として扱う。「いずれでもない」か検索の語の行があると表せない。
pub fn simple_of(c: &Condition) -> Option<Simple> {
    let Condition { r#match, rules, .. } = pruned(c);
    if r#match == Match::Any && rules.len() > 1 {
        return None;
    }
    let mut s = Simple::new();
    for e in rules {
        let r = match e {
            Entry::Group(g) if g.rules.len() == 1 => g.rules.into_iter().next()?,
            Entry::Group(_) => return None,
            Entry::Rule(r) => r,
        };
        if r.op == Op::None
            || r.field == Field::Word
            || (r.op == Op::All && r.values.len() > 1)
            || !picked_in(&s, &r.field).is_empty()
        {
            return None;
        }
        s.insert(r.field, r.values);
    }
    Some(s)
}

pub fn from_simple(name: &str, s: &Simple) -> Condition {
    Condition {
        name: name.to_owned(),
        r#match: Match::All,
        rules: fields_in(s)
            .into_iter()
            .filter_map(|field| {
                let values = picked_in(s, &field).to_vec();
                (!values.is_empty()).then_some(Entry::Rule(Rule {
                    field,
                    op: Op::Any,
                    values,
                }))
            })
            .collect(),
    }
}

/// 段 field の値を re で付け替える。タグの名前を変えたときに使う。
pub fn with_values(c: &Condition, field: &Field, re: impl Fn(&str) -> String) -> Condition {
    let rule = |r: &Rule| {
        if &r.field != field {
            return r.clone();
        }
        let values: IndexSet<String> = r.values.iter().map(|v| re(v)).collect();
        Rule {
            values: values.into_iter().collect(),
            ..r.clone()
        }
    };
    Condition {
        rules: c
            .rules
            .iter()
            .map(|e| match e {
                Entry::Group(g) => Entry::Group(RuleGroup {
                    r#match: g.r#match,
                    rules: g.rules.iter().map(rule).collect(),
                }),
                Entry::Rule(r) => Entry::Rule(rule(r)),
            })
            .collect(),
        ..c.clone()
    }
}

fn match_of(x: Option<&Value>) -> Option<Match> {
    match x?.as_str()? {
        "all" => Some(Match::All),
        "any" => Some(Match::Any),
        _ => None,
    }
}

fn op_of(x: Option<&Value>) -> Option<Op> {
    match x?.as_str()? {
        "any" => Some(Op::Any),
        "all" => Some(Op::All),
        "none" => Some(Op::None),
        _ => None,
    }
}

fn strings(x: Option<&Value>) -> Vec<String> {
    x.and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default()
}

// プラグインの段は、プラグインを外していても条件に残す
fn rule_of(x: &Value) -> Option<Rule> {
    let o = x.as_object()?;
    Some(Rule {
        field: Field::parse(o.get("field")?.as_str()?)?,
        op: op_of(o.get("op"))?,
        values: strings(o.get("values")),
    })
}

/// ファイルから読んだ条件。形の合わない行は捨てる。
pub fn condition_of(x: &Value) -> Condition {
    let Some(o) = x.as_object() else {
        return Condition::default();
    };
    let rules = o
        .get("rules")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|e| {
                    if let Some(group) = e.as_object()
                        && let Some(rules) = group.get("rules").and_then(Value::as_array)
                        && let Some(m) = match_of(group.get("match"))
                    {
                        return Some(Entry::Group(RuleGroup {
                            r#match: m,
                            rules: rules.iter().filter_map(rule_of).collect(),
                        }));
                    }
                    rule_of(e).map(Entry::Rule)
                })
                .collect()
        })
        .unwrap_or_default();
    Condition {
        name: o
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned(),
        r#match: match_of(o.get("match")).unwrap_or_default(),
        rules,
    }
}
