//! 項目の並べ方。

use std::cmp::Ordering;
use std::sync::LazyLock;

use icu_collator::options::CollatorOptions;
use icu_collator::{Collator, CollatorBorrowed};
use icu_locale_core::locale;
use serde::{Deserialize, Serialize};

use crate::library::Item;

static JA: LazyLock<CollatorBorrowed<'static>> = LazyLock::new(|| {
    Collator::try_new(locale!("ja").into(), CollatorOptions::default())
        .expect("日本語の照合のデータがない")
});

/// 日本語の照合の順で比べる。
pub fn compare_ja(a: &str, b: &str) -> Ordering {
    JA.compare(a, b)
}

/// 更新が新しい順。日数が同じなら時刻で比べる。
pub fn newer_first(a: &Item, b: &Item) -> Ordering {
    a.moved
        .cmp(&b.moved)
        .then_with(|| b.mtime.partial_cmp(&a.mtime).unwrap_or(Ordering::Equal))
}

/// 一覧の並び順。moved は更新が新しい順、name は名前の順、kind はノートを先にして種類の順。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Sort {
    #[default]
    Moved,
    Name,
    Kind,
}

/// sort で並べる比べ方。kind_of は種類の名前。
pub fn sorter<K>(sort: Sort, kind_of: K) -> impl Fn(&Item, &Item) -> Ordering
where
    K: Fn(&Item) -> String,
{
    move |a, b| match sort {
        Sort::Name => compare_ja(&a.name, &b.name),
        Sort::Kind => b
            .note
            .cmp(&a.note)
            .then_with(|| compare_ja(&kind_of(a), &kind_of(b)))
            .then_with(|| newer_first(a, b)),
        Sort::Moved => newer_first(a, b),
    }
}
