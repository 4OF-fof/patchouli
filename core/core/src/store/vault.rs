//! 秘匿ライブラリの中身。ファイルとフォルダの名前は 1 つずつ AES-SIV で、ファイルの中身は age で暗号化する。
//!
//! 名前は同じ名前なら同じ暗号文になるので、パスからそのまま置き場所が決まる。暗号文が長い名前は、
//! ハッシュを名前にして、暗号文を隣の「.n」のファイルに置く。「.」で始まるものは暗号化したものではないので、一覧に出さない。
//! 中身は age の形式のままなので、パスワードで取り出した鍵があれば age のコマンドでも復号できる。

use std::ffi::{OsStr, OsString};
use std::fs::{self, File};
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError, RwLock};

use aes_siv::KeyInit;
use aes_siv::siv::Aes256Siv;
use age::secrecy::ExposeSecret;
use age::x25519;
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sha2::{Digest, Sha256, Sha512};

/// これより長い暗号文の名前は、ハッシュに置き換える。
const NAME_MAX: usize = 180;
const LONG: &str = ".l";
const LONG_NAME: &str = ".n";
const CHUNK: u64 = 64 * 1024;
const TAG: u64 = 16;
const NONCE: u64 = 16;

pub struct Vault {
    root: PathBuf,
    identity: x25519::Identity,
    recipient: x25519::Recipient,
    names: Mutex<Aes256Siv>,
}

pub type Stream = age::stream::StreamReader<BufReader<File>>;

fn invalid(m: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, m.into())
}

fn broken(m: impl std::fmt::Display) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, m.to_string())
}

impl Vault {
    pub fn new(root: PathBuf, identity: x25519::Identity) -> Vault {
        let secret = identity.to_string();
        let mut h = Sha512::new();
        h.update(b"patchouli-names\0");
        h.update(secret.expose_secret().as_bytes());
        let key = h.finalize();
        Vault {
            root,
            recipient: identity.to_public(),
            identity,
            names: Mutex::new(Aes256Siv::new_from_slice(&key).expect("64 バイトの鍵")),
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    fn seal_name(&self, name: &str) -> io::Result<String> {
        let mut siv = self.names.lock().unwrap_or_else(PoisonError::into_inner);
        let sealed = siv
            .encrypt::<[&[u8]; 0], &[u8]>([], name.as_bytes())
            .map_err(|_| invalid("名前を暗号化できません"))?;
        Ok(URL_SAFE_NO_PAD.encode(sealed))
    }

    fn open_name(&self, sealed: &str) -> Option<String> {
        let bytes = URL_SAFE_NO_PAD.decode(sealed).ok()?;
        let mut siv = self.names.lock().unwrap_or_else(PoisonError::into_inner);
        let plain = siv.decrypt::<[&[u8]; 0], &[u8]>([], &bytes).ok()?;
        String::from_utf8(plain).ok()
    }

    /// space のアプリが預ける文の鍵。名前や中身の鍵とも、ほかのアプリの鍵とも違う。
    fn texts(&self, space: &str) -> Aes256Siv {
        let secret = self.identity.to_string();
        let mut h = Sha512::new();
        h.update(b"patchouli-text\0");
        h.update(secret.expose_secret().as_bytes());
        h.update(b"\0");
        h.update(space.as_bytes());
        Aes256Siv::new_from_slice(&h.finalize()).expect("64 バイトの鍵")
    }

    /// アプリがライブラリの外に置く文を暗号化する。同じ文でも毎回違う暗号文にする。
    pub fn seal_text(&self, space: &str, text: &str) -> io::Result<String> {
        let nonce = uuid::Uuid::new_v4().into_bytes();
        let sealed = self
            .texts(space)
            .encrypt([&nonce[..]], text.as_bytes())
            .map_err(|_| invalid("文を暗号化できません"))?;
        Ok(URL_SAFE_NO_PAD.encode([&nonce[..], &sealed].concat()))
    }

    pub fn open_text(&self, space: &str, sealed: &str) -> io::Result<String> {
        let wrong = || broken("暗号文が正しくありません");
        let bytes = URL_SAFE_NO_PAD.decode(sealed).map_err(|_| wrong())?;
        let (nonce, body) = bytes.split_at_checked(16).ok_or_else(wrong)?;
        let plain = self
            .texts(space)
            .decrypt([nonce], body)
            .map_err(|_| wrong())?;
        String::from_utf8(plain).map_err(|_| wrong())
    }

    /// 置き場所の名前。長いときは、ハッシュの名前と、隣に置く暗号文。
    fn physical_name(&self, name: &OsStr) -> io::Result<(String, Option<String>)> {
        let name = name
            .to_str()
            .ok_or_else(|| invalid("名前に使えない文字が含まれています"))?;
        let sealed = self.seal_name(name)?;
        if sealed.len() <= NAME_MAX {
            return Ok((sealed, None));
        }
        let hash = URL_SAFE_NO_PAD.encode(Sha256::digest(sealed.as_bytes()));
        Ok((format!("{hash}{LONG}"), Some(sealed)))
    }

    /// path のうち、root より下の名前の並び。
    fn parts<'a>(&self, path: &'a Path) -> io::Result<Vec<&'a OsStr>> {
        let rel = path
            .strip_prefix(&self.root)
            .map_err(|_| invalid("ライブラリの外のパスです"))?;
        rel.components()
            .map(|c| match c {
                Component::Normal(s) => Ok(s),
                Component::CurDir => Ok(OsStr::new("")),
                _ => Err(invalid(format!(
                    "パス「{}」は使用できません",
                    path.display()
                ))),
            })
            .filter(|r| !matches!(r, Ok(s) if s.is_empty()))
            .collect()
    }

    /// path を置く場所。
    pub fn physical(&self, path: &Path) -> io::Result<PathBuf> {
        let mut p = self.root.clone();
        for part in self.parts(path)? {
            p.push(self.physical_name(part)?.0);
        }
        Ok(p)
    }

    /// 長い名前の暗号文を置くファイル。
    fn long_name_of(physical: &Path) -> PathBuf {
        let mut s = physical.as_os_str().to_owned();
        s.push(LONG_NAME);
        PathBuf::from(s)
    }

    /// path を置く場所。長い名前なら、暗号文を隣に書いておく。
    pub fn physical_for_write(&self, path: &Path) -> io::Result<PathBuf> {
        let parts = self.parts(path)?;
        let Some((last, dirs)) = parts.split_last() else {
            return Err(invalid("ライブラリのフォルダ自体には書き込めません"));
        };
        let mut p = self.root.clone();
        for d in dirs {
            p.push(self.physical_name(d)?.0);
        }
        let (name, long) = self.physical_name(last)?;
        p.push(name);
        if let Some(sealed) = long {
            fs::write(Self::long_name_of(&p), sealed)?;
        }
        Ok(p)
    }

    /// 置き場所の名前から、もとの名前。暗号化したものでなければ None。
    pub fn logical_name(&self, physical: &Path) -> Option<OsString> {
        let n = physical.file_name()?.to_str()?;
        if n.starts_with('.') || n.ends_with(LONG_NAME) {
            return None;
        }
        let sealed = if n.ends_with(LONG) {
            fs::read_to_string(Self::long_name_of(physical)).ok()?
        } else {
            n.to_owned()
        };
        self.open_name(sealed.trim()).map(OsString::from)
    }

    pub fn encrypt_to<W: Write>(&self, out: W) -> io::Result<age::stream::StreamWriter<W>> {
        age::Encryptor::with_recipients(std::iter::once(&self.recipient as &dyn age::Recipient))
            .map_err(broken)?
            .wrap_output(out)
    }

    pub fn open(&self, physical: &Path) -> io::Result<Stream> {
        let f = BufReader::new(File::open(physical)?);
        age::Decryptor::new_buffered(f)
            .and_then(|d| d.decrypt(std::iter::once(&self.identity as &dyn age::Identity)))
            .map_err(|e| broken(format!("{}: 復号できません：{e}", physical.display())))
    }

    /// 書きかけを残さないよう、同じフォルダの一時ファイルに書いてから置き換える。
    pub fn write(&self, physical: &Path, mut data: impl Read) -> io::Result<u64> {
        let tmp = temp_beside(physical);
        let written = (|| {
            let mut w = self.encrypt_to(BufWriter::new(File::create(&tmp)?))?;
            let n = io::copy(&mut data, &mut w)?;
            w.finish()?.flush()?;
            Ok(n)
        })();
        match written.and_then(|n| fs::rename(&tmp, physical).map(|()| n)) {
            Ok(n) => Ok(n),
            Err(e) => {
                let _ = fs::remove_file(&tmp);
                Err(e)
            }
        }
    }

    /// 長い名前の暗号文のファイルも一緒に扱う。
    pub fn companions(physical: &Path) -> Vec<PathBuf> {
        let long = Self::long_name_of(physical);
        if long.is_file() { vec![long] } else { vec![] }
    }
}

/// 書きかけを置く場所。「.」で始めて、一覧に出さない。
pub fn temp_beside(physical: &Path) -> PathBuf {
    physical.with_file_name(format!(".{}.tmp", uuid::Uuid::new_v4().simple()))
}

/// 復号した中身の大きさ。age の見出しの長さとチャンクの数から求める。
pub fn plain_len(physical: &Path) -> io::Result<u64> {
    let mut f = File::open(physical)?;
    let total = f.metadata()?.len();
    let mut head = vec![0u8; 4096.min(total as usize)];
    f.read_exact(&mut head)?;
    let at = head
        .windows(5)
        .position(|w| w == b"\n--- ")
        .ok_or_else(|| broken("age ヘッダーが見つかりません"))?;
    let end = head[at + 1..]
        .iter()
        .position(|&b| b == b'\n')
        .ok_or_else(|| broken("age ヘッダーが途中で切れています"))?
        + at
        + 2;
    let payload = total.saturating_sub(end as u64 + NONCE);
    let chunks = payload.div_ceil(CHUNK + TAG).max(1);
    Ok(payload.saturating_sub(chunks * TAG))
}

static MOUNTED: RwLock<Vec<Arc<Vault>>> = RwLock::new(Vec::new());
/// 一度開いてから閉じた秘匿ライブラリ。裏で動いている処理が、暗号化せずに書かないよう止める。
static LOCKED: RwLock<Vec<PathBuf>> = RwLock::new(Vec::new());

/// 解錠している秘匿ライブラリの場所。
pub fn roots() -> Vec<PathBuf> {
    MOUNTED
        .read()
        .unwrap_or_else(PoisonError::into_inner)
        .iter()
        .map(|v| v.root.clone())
        .collect()
}

/// 解錠した秘匿ライブラリ。閉じるまで、この下のパスを暗号化して読み書きする。
pub fn mount(v: Vault) -> Arc<Vault> {
    let v = Arc::new(v);
    let mut m = MOUNTED.write().unwrap_or_else(PoisonError::into_inner);
    m.retain(|x| x.root != v.root);
    m.push(Arc::clone(&v));
    LOCKED
        .write()
        .unwrap_or_else(PoisonError::into_inner)
        .retain(|r| *r != v.root);
    v
}

pub fn unmount(root: &Path) {
    let mut m = MOUNTED.write().unwrap_or_else(PoisonError::into_inner);
    let before = m.len();
    m.retain(|x| x.root != root);
    if m.len() != before {
        LOCKED
            .write()
            .unwrap_or_else(PoisonError::into_inner)
            .push(root.to_owned());
    }
}

/// path を含む秘匿ライブラリ。閉じた秘匿ライブラリの中ならエラー。
pub fn check(path: &Path) -> io::Result<Option<Arc<Vault>>> {
    if let Some(v) = find(path) {
        return Ok(Some(v));
    }
    let locked = LOCKED.read().unwrap_or_else(PoisonError::into_inner);
    if locked.iter().any(|r| path.starts_with(r)) {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "秘匿ライブラリはロックされています",
        ));
    }
    Ok(None)
}

pub fn mounted(root: &Path) -> bool {
    MOUNTED
        .read()
        .unwrap_or_else(PoisonError::into_inner)
        .iter()
        .any(|v| v.root == root)
}

/// path を含む秘匿ライブラリ。
pub fn find(path: &Path) -> Option<Arc<Vault>> {
    MOUNTED
        .read()
        .unwrap_or_else(PoisonError::into_inner)
        .iter()
        .find(|v| path.starts_with(&v.root))
        .cloned()
}
