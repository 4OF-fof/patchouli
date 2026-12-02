//! ライブラリ・プラグインの解決と WASM の実行・サムネイル・アーカイブ・AI。画面（Tauri）には依存せず、
//! 画面に知らせることや画面に頼むことは [`Host`] を通す。

pub mod ai;
mod app;
pub mod archive;
pub mod background;
mod download;
pub mod framed;
pub mod library;
pub mod link;
pub mod net;
pub mod news;
pub mod ops;
pub mod plugin;
pub mod priority;
pub mod search;
mod secret;
pub mod session;
pub mod settings;
pub mod store;
pub mod thumb;
pub mod tidy;
pub mod workspace;

pub use app::{Core, Host, Paths};
