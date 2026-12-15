use std::path::PathBuf;

fn main() {
    // 版は app/package.json の 1 か所で持つ
    let manifest =
        PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("../app/package.json");
    println!("cargo:rerun-if-changed={}", manifest.display());
    let text = std::fs::read_to_string(&manifest).expect("app/package.json を読めない");
    let v: serde_json::Value = serde_json::from_str(&text).expect("app/package.json を読めない");
    let version = v["version"]
        .as_str()
        .expect("app/package.json に version がない");
    println!("cargo:rustc-env=PATCHOULI_VERSION={version}");
    // 配布物に入れる llama.cpp の共有ライブラリの置き場。中身は core の build.rs が入れるが、こちらが先に動くこともあるので、フォルダだけ作っておく
    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    if let Some(target) = out
        .ancestors()
        .find(|d| d.ends_with("build"))
        .and_then(|d| d.ancestors().nth(2))
    {
        let _ = std::fs::create_dir_all(target.join("llama"));
    }
    if std::env::var("CARGO_CFG_TARGET_OS").is_ok_and(|os| os == "linux") {
        println!("cargo:rustc-link-arg-bins=-Wl,-rpath,$ORIGIN:$ORIGIN/../lib/patchouli");
    }
}
