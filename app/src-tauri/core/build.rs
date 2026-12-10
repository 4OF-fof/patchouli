use std::path::{Path, PathBuf};
use std::process::Command;
use std::{env, fs};

const WASM_PLUGINS: [&str; 5] = ["image", "video", "audio", "archive", "youtube"];

const UI_PLUGINS: [&str; 2] = ["youtube", "mermaid"];

fn build_ui() {
    let here = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let plugins = here.join("../../plugins");
    let cli = plugins.join("sdk/cli.ts");
    println!("cargo:rerun-if-changed={}", plugins.join("sdk").display());
    let out = PathBuf::from(env::var("OUT_DIR").unwrap()).join("ui");
    let mut items = String::new();
    for p in UI_PLUGINS {
        let dir = plugins.join(p);
        println!("cargo:rerun-if-changed={}", dir.join("script.ts").display());
        println!(
            "cargo:rerun-if-changed={}",
            dir.join("plugin.json").display()
        );
        let dest = out.join(p);
        let status = Command::new("node")
            .arg(&cli)
            .args(["build", "--no-wasm", "--out"])
            .arg(&dest)
            .arg(&dir)
            .status()
            .expect("組み込み UI のビルドを始められない（Node が要る）");
        assert!(
            status.success(),
            "組み込み UI をビルドできない（app で pnpm install が要る）"
        );
        let mut stack = vec![dest.clone()];
        while let Some(d) = stack.pop() {
            for e in fs::read_dir(&d).unwrap().flatten() {
                let path = e.path();
                if path.is_dir() {
                    stack.push(path);
                    continue;
                }
                let rel = path
                    .strip_prefix(&dest)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                if rel == "plugin.json" {
                    continue;
                }
                items.push_str(&format!(
                    "    ({p:?}, {rel:?}, include_bytes!({:?})),\n",
                    path.to_string_lossy()
                ));
            }
        }
    }
    fs::write(
        PathBuf::from(env::var("OUT_DIR").unwrap()).join("ui_files.rs"),
        format!("&[\n{items}]\n"),
    )
    .unwrap();
}

fn build_plugins() {
    let here = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let plugins = here.join("../../plugins");
    for p in ["sdk/wit", "shared", "Cargo.toml", "Cargo.lock"] {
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
/// 配布物に入れる分は target/llama に置く（tauri.*.conf.json の resources）。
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
    let profile = PathBuf::from(env::var("OUT_DIR").unwrap())
        .ancestors()
        .nth(3)
        .unwrap()
        .to_owned();
    let bundle = profile.parent().unwrap().join("llama");
    fs::create_dir_all(&bundle).unwrap();
    let mut dests = vec![profile.clone(), profile.join("deps")];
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
    build_ui();
    copy_llama();
}
