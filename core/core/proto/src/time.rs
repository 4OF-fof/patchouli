//! UTC の日付。コア・CLI・ライブラリの形式（削除の印など）で同じ書き方にする。

use std::time::{SystemTime, UNIX_EPOCH};

/// 1970-01-01 からの日数を年・月・日にする。
pub fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// 1970-01-01 からの秒を、年・月・日と、その日の 0 時からの秒にする。
pub fn split(secs: i64) -> ((i64, u32, u32), i64) {
    (civil(secs.div_euclid(86_400)), secs.rem_euclid(86_400))
}

pub fn secs(t: SystemTime) -> i64 {
    t.duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs()) as i64
}

/// RFC 3339 の UTC の日時（「2026-12-13T09:30:00Z」）。
pub fn rfc3339(t: SystemTime) -> String {
    let ((y, m, d), r) = split(secs(t));
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        r / 3600,
        r / 60 % 60,
        r % 60
    )
}
