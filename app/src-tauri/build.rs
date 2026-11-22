use std::path::PathBuf;

fn main() {
    // 配布物に入れる llama.cpp の共有ライブラリの置き場（tauri.*.conf.json の resources）。
    // 中身は core の build.rs が入れるが、こちらが先に動くこともあるので、フォルダだけ作っておく
    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    if let Some(target) = out.ancestors().nth(4) {
        let _ = std::fs::create_dir_all(target.join("llama"));
    }
    // 開発中は実行ファイルの隣、配布物ではリソースの場所（/usr/lib/Patchouli）から読む
    if std::env::var("CARGO_CFG_TARGET_OS").is_ok_and(|os| os == "linux") {
        println!("cargo:rustc-link-arg-bins=-Wl,-rpath,$ORIGIN:$ORIGIN/../lib/Patchouli");
    }
    tauri_build::build()
}
