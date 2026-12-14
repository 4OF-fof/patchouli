//! AI の子プロセスの中身。本体の実行ファイルを ARG 付きで起動すると、モデルを読み込み、
//! 標準入力から 1 行ずつ頼みを受けて、標準出力にベクトルを返す。
//! 入力の組み立ては llama-server の /v1/embeddings に合わせている。

use std::ffi::{CStr, CString, c_char, c_void};
use std::io::{BufRead, Write};
use std::path::Path;
use std::ptr;
use std::sync::atomic::{AtomicBool, Ordering};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use llama_cpp_sys_2 as sys;
use serde::{Deserialize, Serialize};

pub const ARG: &str = "--ai-worker";
pub const DEVICES_ARG: &str = "--ai-devices";
/// GPU の選び方。AI エンジンに任せる。
pub const GPU_AUTO: &str = "auto";
/// GPU の選び方。GPU を使わない。
pub const GPU_CPU: &str = "cpu";

/// 応答の行の頭。llama.cpp が標準出力に書いたものと分ける。
pub(super) const MARK: &str = "\u{1e}patchouli:";

const N_CTX: u32 = 8192;
const N_GPU_LAYERS: i32 = 99;
const IMAGE_MAX_TOKENS: i32 = 280;

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub(super) enum Request {
    Text {
        text: String,
    },
    /// 画像か音声のファイルの中身（base64）。
    Media {
        parts: Vec<String>,
    },
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Reply {
    Ready,
    Vector(Vec<f32>),
    Devices(Vec<String>),
    Error(String),
    EngineError(String),
}

/// 子プロセスとして起動されたなら、その仕事をして終了コードを返す。
pub fn from_args() -> Option<i32> {
    let mut args = std::env::args_os().skip(1);
    let first = args.next()?;
    match first.to_str()? {
        ARG => {
            let (Some(model), Some(mmproj), Some(gpu)) = (args.next(), args.next(), args.next())
            else {
                return Some(2);
            };
            Some(serve(
                Path::new(&model),
                Path::new(&mmproj),
                &gpu.to_string_lossy(),
            ))
        }
        DEVICES_ARG => Some(devices()),
        _ => None,
    }
}

fn reply(r: &Reply) {
    let mut out = std::io::stdout().lock();
    let line = serde_json::to_string(r).unwrap_or_default();
    let _ = writeln!(out, "{MARK}{line}");
    let _ = out.flush();
}

/// 警告と失敗だけを標準エラーに書く。CONT は直前の行の続きなので、直前の行に合わせる。
unsafe extern "C" fn log(level: sys::ggml_log_level, text: *const c_char, _: *mut c_void) {
    static SHOWN: AtomicBool = AtomicBool::new(false);
    let shown = if level == sys::GGML_LOG_LEVEL_CONT {
        SHOWN.load(Ordering::Relaxed)
    } else {
        let s = level >= sys::GGML_LOG_LEVEL_WARN;
        SHOWN.store(s, Ordering::Relaxed);
        s
    };
    if shown && !text.is_null() {
        eprint!("{}", unsafe { CStr::from_ptr(text) }.to_string_lossy());
    }
}

/// 同梱した ggml のバックエンド（CPU の種類ごと・GPU）を読み込む。macOS では本体に組み込んである。
fn load_backends() {
    unsafe {
        sys::llama_log_set(Some(log), ptr::null_mut());
        sys::mtmd_log_set(Some(log), ptr::null_mut());
        sys::mtmd_helper_log_set(Some(log), ptr::null_mut());
    }
    #[cfg(not(target_os = "macos"))]
    if let Some(d) = backends_dir().and_then(|d| CString::new(d.to_string_lossy().as_bytes()).ok())
    {
        unsafe { sys::ggml_backend_load_all_from_path(d.as_ptr()) }
    }
}

/// バックエンドを置いた場所。開発中と Windows では実行ファイルの隣に、Linux の配布物ではリソースの場所に置く。
#[cfg(not(target_os = "macos"))]
fn backends_dir() -> Option<std::path::PathBuf> {
    let exe = std::env::current_exe().ok()?;
    let here = exe.parent()?;
    let dirs = [
        here.to_owned(),
        #[cfg(target_os = "linux")]
        here.join("../lib/Patchouli"),
    ];
    let prefix = if cfg!(windows) {
        "ggml-cpu"
    } else {
        "libggml-cpu"
    };
    dirs.into_iter().find(|d| {
        std::fs::read_dir(d).is_ok_and(|mut es| {
            es.any(|e| e.is_ok_and(|e| e.file_name().to_string_lossy().starts_with(prefix)))
        })
    })
}

fn threads() -> i32 {
    std::thread::available_parallelism().map_or(4, |n| (n.get() / 2).max(1) as i32)
}

fn c_path(p: &Path) -> Result<CString, String> {
    let s = p.to_str().ok_or("パスを UTF-8 にできません")?;
    CString::new(s).map_err(|e| e.to_string())
}

/// GPU の名前とデバイス。load_backends のあとに呼ぶ。
fn gpu_devices() -> Vec<(String, sys::ggml_backend_dev_t)> {
    let mut out = Vec::new();
    unsafe {
        for i in 0..sys::ggml_backend_dev_count() {
            let d = sys::ggml_backend_dev_get(i);
            let t = sys::ggml_backend_dev_type(d);
            if t == sys::GGML_BACKEND_DEVICE_TYPE_GPU || t == sys::GGML_BACKEND_DEVICE_TYPE_IGPU {
                let desc = sys::ggml_backend_dev_description(d);
                if !desc.is_null() {
                    out.push((CStr::from_ptr(desc).to_string_lossy().into_owned(), d));
                }
            }
        }
    }
    out
}

fn devices() -> i32 {
    load_backends();
    reply(&Reply::Devices(
        gpu_devices().into_iter().map(|(n, _)| n).collect(),
    ));
    0
}

fn serve(model: &Path, mmproj: &Path, gpu: &str) -> i32 {
    #[cfg(unix)]
    watch_parent();
    let mut ai = match Ai::load(model, mmproj, gpu) {
        Ok(ai) => ai,
        Err(e) => {
            reply(&Reply::Error(e));
            return 1;
        }
    };
    reply(&Reply::Ready);
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let r = match serde_json::from_str::<Request>(&line) {
            Ok(req) => match ai.run(req) {
                Ok(v) => Reply::Vector(v),
                Err(super::Fault::Input(e)) => Reply::Error(e),
                Err(super::Fault::Engine(e)) => Reply::EngineError(e),
            },
            Err(e) => Reply::Error(e.to_string()),
        };
        reply(&r);
    }
    0
}

/// 本体が落ちたら、計算の途中でも終わる。Windows では本体がジョブに入れて止める。
#[cfg(unix)]
fn watch_parent() {
    let parent = std::os::unix::process::parent_id();
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(std::time::Duration::from_secs(1));
            if std::os::unix::process::parent_id() != parent {
                std::process::exit(0);
            }
        }
    });
}

struct Ai {
    model: *mut sys::llama_model,
    ctx: *mut sys::llama_context,
    mtmd: *mut sys::mtmd_context,
}

impl Drop for Ai {
    fn drop(&mut self) {
        unsafe {
            if !self.mtmd.is_null() {
                sys::mtmd_free(self.mtmd);
            }
            if !self.ctx.is_null() {
                sys::llama_free(self.ctx);
            }
            if !self.model.is_null() {
                sys::llama_model_free(self.model);
            }
            sys::llama_backend_free();
        }
    }
}

/// 一度に流す入力。トークンと、画像・音声のベクトルを位置の順に並べる。
struct Batch(*mut sys::llama_batch_ext);

impl Drop for Batch {
    fn drop(&mut self) {
        unsafe { sys::llama_batch_ext_free(self.0) }
    }
}

impl Batch {
    fn new(ctx: *mut sys::llama_context) -> Result<Self, String> {
        let b = unsafe { sys::llama_batch_ext_init(ctx) };
        if b.is_null() {
            return Err("入力の準備に失敗しました".into());
        }
        Ok(Self(b))
    }

    fn place(&self, idx: i32, pos: i32) -> Result<(), String> {
        if idx < 0 {
            return Err(if idx == -1 {
                "入力が長すぎます".into()
            } else {
                format!("入力の準備に失敗しました（{idx}）")
            });
        }
        unsafe {
            sys::llama_batch_ext_set_pos(self.0, idx, &pos);
            sys::llama_batch_ext_set_output_embd(self.0, idx, true);
        }
        Ok(())
    }

    fn token(&self, t: sys::llama_token, pos: i32) -> Result<(), String> {
        self.place(unsafe { sys::llama_batch_ext_add_token(self.0, 0, t) }, pos)
    }

    /// row は呼び出し側が decode し終えるまで持つ。
    fn embd(&self, row: &[f32], pos: i32) -> Result<(), String> {
        let e = sys::llama_embd {
            data: row.as_ptr(),
            n_rows: 1,
            n_embd: row.len(),
        };
        self.place(unsafe { sys::llama_batch_ext_add_embd(self.0, 0, e) }, pos)
    }
}

struct Bitmap(*mut sys::mtmd_bitmap);

impl Drop for Bitmap {
    fn drop(&mut self) {
        unsafe { sys::mtmd_bitmap_free(self.0) }
    }
}

struct Chunks(*mut sys::mtmd_input_chunks);

impl Drop for Chunks {
    fn drop(&mut self) {
        unsafe { sys::mtmd_input_chunks_free(self.0) }
    }
}

impl Ai {
    fn load(model: &Path, mmproj: &Path, gpu: &str) -> Result<Self, String> {
        load_backends();
        unsafe { sys::llama_backend_init() };
        let mut ai = Self {
            model: ptr::null_mut(),
            ctx: ptr::null_mut(),
            mtmd: ptr::null_mut(),
        };
        let threads = threads();
        let chosen = match gpu {
            GPU_AUTO | GPU_CPU => None,
            name => Some(
                gpu_devices()
                    .into_iter()
                    .find(|(n, _)| n == name)
                    .map(|(_, d)| d)
                    .ok_or_else(|| {
                        format!(
                            "GPU「{name}」が見つかりません。AI の設定で GPU を選び直してください"
                        )
                    })?,
            ),
        };
        // 使うデバイスの一覧。null で終える。CPU だけのときは空にする
        let mut devices = [chosen.unwrap_or(ptr::null_mut()), ptr::null_mut()];
        unsafe {
            let mut mp = sys::llama_model_default_params();
            mp.n_gpu_layers = if gpu == GPU_CPU { 0 } else { N_GPU_LAYERS };
            if gpu != GPU_AUTO {
                mp.devices = devices.as_mut_ptr();
            }
            ai.model = sys::llama_model_load_from_file(c_path(model)?.as_ptr(), mp);
            if ai.model.is_null() {
                return Err("モデルの読み込みに失敗しました".into());
            }
            let mut cp = sys::llama_context_default_params();
            cp.n_ctx = N_CTX;
            cp.n_batch = N_CTX;
            // 前後を見て合わせるモデルなので、入力を 1 回で流す
            cp.n_ubatch = N_CTX;
            cp.n_seq_max = 1;
            cp.embeddings = true;
            cp.n_threads = threads;
            cp.n_threads_batch = threads;
            ai.ctx = sys::llama_init_from_model(ai.model, cp);
            if ai.ctx.is_null() {
                return Err("モデルの準備に失敗しました".into());
            }
            let mut tp = sys::mtmd_context_params_default();
            tp.use_gpu = gpu != GPU_CPU;
            if let Some(d) = chosen {
                tp.device = d;
            }
            tp.print_timings = false;
            tp.n_threads = threads;
            tp.image_max_tokens = IMAGE_MAX_TOKENS;
            ai.mtmd = sys::mtmd_init_from_file(c_path(mmproj)?.as_ptr(), ai.model, tp);
            if ai.mtmd.is_null() {
                return Err("画像と音声のモデルの読み込みに失敗しました".into());
            }
        }
        Ok(ai)
    }

    fn run(&mut self, req: Request) -> Result<Vec<f32>, super::Fault> {
        match req {
            Request::Text { text } => self.text(&text),
            Request::Media { parts } => {
                let bytes = parts
                    .iter()
                    .map(|p| {
                        STANDARD
                            .decode(p)
                            .map_err(|e| super::Fault::Input(e.to_string()))
                    })
                    .collect::<Result<Vec<_>, _>>()?;
                self.media(&bytes)
            }
        }
    }

    fn tokenize(&self, text: &str) -> Result<Vec<sys::llama_token>, String> {
        let vocab = unsafe { sys::llama_model_get_vocab(self.model) };
        let len = i32::try_from(text.len()).map_err(|_| "入力が長すぎます")?;
        let mut out = vec![0; text.len() + 8];
        loop {
            let n = unsafe {
                sys::llama_tokenize(
                    vocab,
                    text.as_ptr().cast(),
                    len,
                    out.as_mut_ptr(),
                    out.len() as i32,
                    true,
                    true,
                )
            };
            if n >= 0 {
                out.truncate(n as usize);
                return Ok(out);
            }
            if n == i32::MIN {
                return Err("入力が長すぎます".into());
            }
            out.resize(n.unsigned_abs() as usize, 0);
        }
    }

    /// 長い文章は、入る分だけ前から使う。
    fn text(&mut self, text: &str) -> Result<Vec<f32>, super::Fault> {
        let mut tokens = self.tokenize(text).map_err(super::Fault::Input)?;
        let Some(&last) = tokens.last() else {
            return Err(super::Fault::Input("入力が空です".into()));
        };
        if tokens.len() > N_CTX as usize {
            // 最後のトークンは、文章の終わりの印
            tokens.truncate(N_CTX as usize - 1);
            tokens.push(last);
        }
        let batch = Batch::new(self.ctx).map_err(super::Fault::Engine)?;
        for (i, t) in tokens.iter().enumerate() {
            batch.token(*t, i as i32).map_err(super::Fault::Engine)?;
        }
        self.decode(&batch).map_err(super::Fault::Engine)
    }

    /// 画像か音声を、それぞれ印に置き換えた文章として渡す。
    fn media(&mut self, parts: &[Vec<u8>]) -> Result<Vec<f32>, super::Fault> {
        let mut bitmaps = Vec::with_capacity(parts.len());
        for b in parts {
            let w = unsafe {
                sys::mtmd_helper_bitmap_init_from_buf(
                    self.mtmd,
                    b.as_ptr(),
                    b.len(),
                    false,
                    sys::mtmd_helper_init_opt_default(),
                )
            };
            if w.bitmap.is_null() {
                return Err(super::Fault::Input(
                    "画像または音声の読み込みに失敗しました".into(),
                ));
            }
            bitmaps.push(Bitmap(w.bitmap));
        }
        let marker = unsafe { CStr::from_ptr(sys::mtmd_default_marker()) }
            .to_string_lossy()
            .repeat(parts.len());
        let text = CString::new(marker).map_err(|e| super::Fault::Input(e.to_string()))?;
        let input = sys::mtmd_input_text {
            text: text.as_ptr(),
            text_len: text.as_bytes().len(),
            add_special: true,
            parse_special: true,
        };
        let chunks = Chunks(unsafe { sys::mtmd_input_chunks_init() });
        let mut ptrs: Vec<*const sys::mtmd_bitmap> =
            bitmaps.iter().map(|b| b.0.cast_const()).collect();
        let r = unsafe {
            sys::mtmd_tokenize(self.mtmd, chunks.0, &input, ptrs.as_mut_ptr(), ptrs.len())
        };
        if r != 0 {
            return Err(super::Fault::Input(format!(
                "画像または音声の前処理に失敗しました（{r}）"
            )));
        }
        let n_embd = unsafe { sys::llama_model_n_embd_inp(self.model) } as usize;
        let chunk = |i| unsafe { sys::mtmd_input_chunks_get(chunks.0, i) };
        let is_text =
            |c| unsafe { sys::mtmd_input_chunk_get_type(c) } == sys::MTMD_INPUT_CHUNK_TYPE_TEXT;
        // 解析の出力は次の解析で上書きされ、バッチは行を指すだけなので、先に全部を写しておく
        let mut rows: Vec<Option<Vec<f32>>> = Vec::new();
        for i in 0..unsafe { sys::mtmd_input_chunks_size(chunks.0) } {
            let c = chunk(i);
            if is_text(c) {
                rows.push(None);
                continue;
            }
            if unsafe { sys::mtmd_encode_chunk(self.mtmd, c) } != 0 {
                return Err(super::Fault::Engine(
                    "画像または音声の解析に失敗しました".into(),
                ));
            }
            let n = unsafe { sys::mtmd_input_chunk_get_n_tokens(c) };
            let out = unsafe { sys::mtmd_get_output_embd(self.mtmd) };
            rows.push(Some(
                unsafe { std::slice::from_raw_parts(out, n * n_embd) }.to_vec(),
            ));
        }
        let batch = Batch::new(self.ctx).map_err(super::Fault::Engine)?;
        let mut pos = 0;
        for (i, row) in rows.iter().enumerate() {
            match row {
                None => {
                    let mut n = 0;
                    let p = unsafe { sys::mtmd_input_chunk_get_tokens_text(chunk(i), &mut n) };
                    for t in unsafe { std::slice::from_raw_parts(p, n) } {
                        batch.token(*t, pos).map_err(super::Fault::Engine)?;
                        pos += 1;
                    }
                }
                Some(r) => {
                    for e in r.chunks_exact(n_embd) {
                        batch.embd(e, pos).map_err(super::Fault::Engine)?;
                        pos += 1;
                    }
                }
            }
        }
        self.decode(&batch).map_err(super::Fault::Engine)
    }

    fn decode(&mut self, batch: &Batch) -> Result<Vec<f32>, String> {
        unsafe {
            let mem = sys::llama_get_memory(self.ctx);
            if !mem.is_null() {
                sys::llama_memory_clear(mem, true);
            }
            let r = sys::llama_process(self.ctx, sys::LLAMA_PROCESS_TYPE_DECODE, batch.0);
            if r != 0 {
                return Err(format!("ベクトルの計算に失敗しました（{r}）"));
            }
            let p = sys::llama_get_embeddings_seq(self.ctx, 0);
            if p.is_null() {
                return Err("ベクトルを取得できません".into());
            }
            let n = sys::llama_model_n_embd_out(self.model) as usize;
            Ok(std::slice::from_raw_parts(p, n).to_vec())
        }
    }
}
