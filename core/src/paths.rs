//! コアが使うフォルダ。設定は移動するプロファイル（Windows は %APPDATA%）、ほかは端末に置く（%LOCALAPPDATA%）。

use std::path::PathBuf;

use patchouli_core::Paths;
use patchouli_proto::IDENT;

pub struct Places {
    pub config: PathBuf,
    pub data: PathBuf,
    pub logs: PathBuf,
}

impl Places {
    pub fn new() -> Places {
        let config = dirs::config_dir()
            .unwrap_or_else(std::env::temp_dir)
            .join(IDENT);
        let data = dirs::data_local_dir()
            .unwrap_or_else(std::env::temp_dir)
            .join(IDENT);
        Places {
            logs: data.join("logs"),
            config,
            data,
        }
    }

    pub fn core(&self) -> Paths {
        Paths {
            data: self.data.clone(),
            cache: self.data.join("cache"),
            config: self.config.clone(),
        }
    }
}
