//! スマートフォルダ。素材の一覧の絞り込みの条件に名前を付けて保存したもの。

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::condition::{Condition, condition_of};

/// id は名前を変えても変わらない。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SmartFolder {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub filter: Condition,
}

/// ほかのスマートフォルダと重ならない名前。「新しいスマートフォルダ」、重なれば「新しいスマートフォルダ 2」…にする。
pub fn new_smart_folder_name(folders: &[SmartFolder]) -> String {
    let base = "新しいスマートフォルダ";
    let used: HashSet<&str> = folders.iter().map(|f| f.name.as_str()).collect();
    let mut name = base.to_owned();
    let mut n = 2;
    while used.contains(name.as_str()) {
        name = format!("{base} {n}");
        n += 1;
    }
    name
}

/// ファイルから読んだスマートフォルダ。id と名前のないものと、同じ id の 2 つめ以降は捨てる。
pub fn smart_folders_of(x: &Value) -> Vec<SmartFolder> {
    let mut seen: HashSet<&str> = HashSet::new();
    let Some(list) = x.as_array() else {
        return Vec::new();
    };
    list.iter()
        .filter_map(|f| {
            let f = f.as_object()?;
            let id = f.get("id")?.as_str().filter(|id| !id.is_empty())?;
            let name = f.get("name")?.as_str()?;
            if !seen.insert(id) {
                return None;
            }
            Some(SmartFolder {
                id: id.to_owned(),
                name: name.to_owned(),
                filter: f.get("filter").map(condition_of).unwrap_or_default(),
            })
        })
        .collect()
}
