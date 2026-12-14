fn main() {
    #[cfg(windows)]
    icon();
}

/// アイコンを ID 1 で埋め込む。GPUI の窓とトレイが、どちらもこの ID で読み出す。
#[cfg(windows)]
fn icon() {
    use std::path::PathBuf;
    let dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let ico = dir.join("../icons/icon.ico");
    println!("cargo:rerun-if-changed={}", ico.display());
    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    let rc = out.join("patchouli.rc");
    let path = ico.display().to_string().replace('\\', "\\\\");
    std::fs::write(&rc, format!("1 ICON \"{path}\"\n")).unwrap();
    embed_resource::compile(&rc, embed_resource::NONE)
        .manifest_optional()
        .unwrap();
}
