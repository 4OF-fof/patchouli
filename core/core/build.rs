use std::path::{Path, PathBuf};
use std::process::Command;
use std::{env, fs};

const WASM_PLUGINS: [&str; 5] = ["image", "video", "audio", "archive", "youtube"];

fn build_plugins() {
    let here = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let plugins = here.join("../plugins");
    println!(
        "cargo:rerun-if-changed={}",
        here.join("../../sdk/plugin/wit").display()
    );
    for p in ["shared", "Cargo.toml", "Cargo.lock"] {
        println!("cargo:rerun-if-changed={}", plugins.join(p).display());
    }
    for p in WASM_PLUGINS {
        println!(
            "cargo:rerun-if-changed={}",
            plugins.join(p).join("src").display()
        );
        println!(
            "cargo:rerun-if-changed={}",
            plugins.join(p).join("Cargo.toml").display()
        );
    }
    // 外側の cargo とロックがぶつからないよう、置き場所を分ける
    let target = here.join("../target/plugins");
    let status = Command::new(env::var("CARGO").unwrap_or_else(|_| "cargo".into()))
        .args([
            "--config",
            "target.wasm32-wasip2.rustflags=['-C','target-feature=+simd128']",
            "build",
            "--release",
            "--target",
            "wasm32-wasip2",
            "--manifest-path",
        ])
        .arg(plugins.join("Cargo.toml"))
        .arg("--target-dir")
        .arg(&target)
        // 外側のビルドの指定（ホスト向けのフラグなど）を持ち込まない
        .env_remove("CARGO_ENCODED_RUSTFLAGS")
        .env_remove("RUSTFLAGS")
        .env_remove("CARGO_BUILD_TARGET")
        .env_remove("CARGO_TARGET_DIR")
        // clippy で調べているときも、プラグインは普通にビルドする
        .env_remove("RUSTC_WORKSPACE_WRAPPER")
        .env_remove("CLIPPY_ARGS")
        .status()
        .expect("プラグインのビルドを始められない");
    assert!(
        status.success(),
        "プラグインをビルドできない（rustup target add wasm32-wasip2 が要る）"
    );
    let out = PathBuf::from(env::var("OUT_DIR").unwrap());
    for p in WASM_PLUGINS {
        let wasm = target.join(format!("wasm32-wasip2/release/patchouli_plugin_{p}.wasm"));
        fs::copy(&wasm, out.join(format!("{p}.wasm")))
            .unwrap_or_else(|e| panic!("{}: {e}", wasm.display()));
    }
}

fn is_shared_lib(name: &str) -> bool {
    name.ends_with(".dll")
        || name.ends_with(".dylib")
        || name.ends_with(".so")
        || name.contains(".so.")
}

fn copy_changed(from: &Path, to: &Path) {
    let same = |a: &fs::Metadata, b: &fs::Metadata| {
        a.len() == b.len() && a.modified().ok() <= b.modified().ok()
    };
    if let (Ok(a), Ok(b)) = (fs::metadata(from), fs::metadata(to))
        && same(&a, &b)
    {
        return;
    }
    if let Err(e) = fs::copy(from, to) {
        println!(
            "cargo:warning={} を {} にコピーできない: {e}",
            from.display(),
            to.display()
        );
    }
}

/// llama.cpp の共有ライブラリと ggml のバックエンドを、実行ファイルとテストの隣に置く。
/// 配布物に入れる分は target/llama に置く（scripts/package.ts がインストーラーに入れる）。
fn copy_llama() {
    let Ok(backends) = env::var("DEP_LLAMA_BACKENDS_DIR") else {
        return;
    };
    let backends = PathBuf::from(backends);
    let Some(out) = backends.parent() else {
        return;
    };
    let windows = env::var("CARGO_CFG_TARGET_OS").is_ok_and(|os| os == "windows");
    let libs = out.join(if windows { "bin" } else { "lib" });
    // OUT_DIR の build から下の段の数は cargo の版で変わる
    let profile = PathBuf::from(env::var("OUT_DIR").unwrap())
        .ancestors()
        .find(|d| d.ends_with("build"))
        .and_then(Path::parent)
        .unwrap()
        .to_owned();
    let bundle = profile.parent().unwrap().join("llama");
    fs::create_dir_all(&bundle).unwrap();
    let mut dests = vec![profile.clone()];
    let deps = profile.join("deps");
    if deps.is_dir() {
        dests.push(deps);
    }
    if env::var("PROFILE").is_ok_and(|p| p == "release") {
        dests.push(bundle);
    }
    for dir in [&libs, &backends] {
        println!("cargo:rerun-if-changed={}", dir.display());
        for e in fs::read_dir(dir).into_iter().flatten().flatten() {
            let name = e.file_name();
            if !is_shared_lib(&name.to_string_lossy()) {
                continue;
            }
            for d in &dests {
                copy_changed(&e.path(), &d.join(&name));
            }
        }
    }
}

fn main() {
    build_plugins();
    copy_llama();
}
