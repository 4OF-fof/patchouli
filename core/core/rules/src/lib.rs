//! ライブラリの規則。どのアプリから使っても同じ結果になるよう、コアと Cloudflare のコアが共有する。
//! 時計・ファイル・スレッドは使わず、今日の日付などは引数で受ける。文字列の位置は、それぞれの doc コメントに数え方を書く。

pub mod condition;
pub mod library;
pub mod link;
pub mod note;
pub mod search;
pub mod smart_folder;
pub mod sort;
pub mod tag;

pub use library::{Folder, Item, Library, Place};
