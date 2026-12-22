//! ライブラリ・プラグインの解決と WASM の実行・サムネイル・アーカイブ・AI。
//! 外に知らせることは [`Host`] を通す。

pub mod ai;
mod app;
pub mod appdata;
pub mod archive;
pub mod background;
mod download;
pub mod fetch;
pub mod framed;
pub mod library;
pub mod link;
pub mod net;
pub mod news;
pub mod notes;
pub mod ops;
pub mod plugin;
mod pool;
pub mod priority;
mod rules;
pub mod search;
mod secret;
pub mod session;
pub mod settings;
mod sniff;
pub mod store;
pub mod thumb;
pub mod tidy;
pub mod uploads;
pub mod work;

pub use app::{Core, Host, Paths};
