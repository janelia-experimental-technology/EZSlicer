//! The files this PC sent to ChiTu printers, so a print's progress can name the file and its
//! layer (resin_slicer/sent_files.py, and formats/ctb.py read_layer_starts).
//!
//! ChiTu boards say only how far into the file they've read (M4000 `D:<byte>/<file size>/<paused>`),
//! not which file. When the size being printed is the size of a file sent from here, that's the
//! file, and its layer table turns the byte into the layer.
//!
//! Kept in `<data folder>/sent-files.json`: `EZSLICER_DATA_DIR`, else `%LOCALAPPDATA%\EZSlicer`,
//! else `~/.local/share/ezslicer`. Shared with the Python engine and EZSlicer's window.

use super::material::read_head;
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

pub const FILE_NAME: &str = "sent-files.json";
pub const KEEP_PER_PRINTER: usize = 20;

pub fn data_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("EZSLICER_DATA_DIR").filter(|v| !v.is_empty()) {
        return PathBuf::from(dir);
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty()) {
        return PathBuf::from(local).join("EZSlicer");
    }
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).unwrap_or_default();
    PathBuf::from(home).join(".local").join("share").join("ezslicer")
}

fn file_path() -> PathBuf {
    data_dir().join(FILE_NAME)
}

fn load() -> Map<String, Value> {
    std::fs::read_to_string(file_path())
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|value| match value {
            Value::Object(map) => Some(map),
            _ => None,
        })
        .unwrap_or_default()
}

fn key(ip: &str) -> String {
    format!("chitu:{ip}")
}

/// Remember a file sent to the ChiTu printer at ip (newest first; the oldest are dropped).
pub fn record(ip: &str, name: &str, size: u64, layer_starts: Option<&[u64]>) -> std::io::Result<()> {
    let mut data = load();
    let starts = layer_starts.unwrap_or(&[]);
    let mut entries: Vec<Value> = data
        .get(&key(ip))
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter(|e| e.get("name").and_then(Value::as_str) != Some(name) && !size_equals(e.get("size"), size))
                .cloned()
                .collect()
        })
        .unwrap_or_default();
    entries.insert(
        0,
        json!({
            "name": name,
            "size": size,
            "layers": starts.len(),
            "starts": starts,
            "sentAt": local_timestamp(),
        }),
    );
    entries.truncate(KEEP_PER_PRINTER);
    data.insert(key(ip), Value::Array(entries));
    let path = file_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let temp = path.with_file_name(format!("{FILE_NAME}.{}.tmp", std::process::id()));
    std::fs::write(&temp, serde_json::to_string(&Value::Object(data)).unwrap_or_default())?;
    std::fs::rename(&temp, &path)
}

fn size_equals(value: Option<&Value>, size: u64) -> bool {
    match value {
        Some(Value::Number(n)) => n.as_u64() == Some(size) || n.as_f64() == Some(size as f64),
        _ => false,
    }
}

/// The file sent to that printer whose size is the one it's printing, or None.
pub fn lookup(ip: &str, size: u64) -> Option<Value> {
    if size == 0 {
        return None;
    }
    load()
        .get(&key(ip))
        .and_then(Value::as_array)?
        .iter()
        .find(|entry| size_equals(entry.get("size"), size))
        .cloned()
}

/// The layer (1-based) the printer is on at that byte of the file, or None without a layer table.
pub fn layer_at(entry: &Value, position: u64) -> Option<u64> {
    let starts: Vec<f64> = entry.get("starts").and_then(Value::as_array)?.iter().filter_map(Value::as_f64).collect();
    if starts.is_empty() {
        return None;
    }
    // bisect_right on a sorted list: how many starts are <= position
    let position = position as f64;
    let (mut lo, mut hi) = (0usize, starts.len());
    while lo < hi {
        let mid = (lo + hi) / 2;
        if position < starts[mid] {
            hi = mid;
        } else {
            lo = mid + 1;
        }
    }
    Some(lo.clamp(1, starts.len()) as u64)
}

const PAGE_SIZE: u64 = 1 << 32;
const LAYER_REF_TAG: u32 = 0x58; // the third word of each layer table entry
const SCAN_BYTES: usize = 1 << 20; // the previews and the layer table sit near the start

/// Where each layer's data starts in a CTB that EZSlicer wrote (None for any other file). The
/// layer table sits right after the small preview, found by its size (200 x 125, or 300 x 225).
pub fn read_layer_starts(path: &Path) -> Option<Vec<u64>> {
    let head = read_head(path, SCAN_BYTES)?;
    let size = std::fs::metadata(path).ok()?.len();
    let u32_at = |at: usize| u32::from_le_bytes([head[at], head[at + 1], head[at + 2], head[at + 3]]);
    for (width, height) in [(200u32, 125u32), (300, 225)] {
        let mut needle = width.to_le_bytes().to_vec();
        needle.extend_from_slice(&height.to_le_bytes());
        let Some(at) = super::util::find(&head, &needle, 0) else { continue };
        if at + 16 > head.len() {
            continue;
        }
        let offset = u32_at(at + 8) as u64;
        let length = u32_at(at + 12) as u64;
        let mut table = offset + length;
        let mut starts: Vec<u64> = Vec::new();
        while table + 16 <= head.len() as u64 {
            let t = table as usize;
            let (start, page, tag, zero) = (u32_at(t) as u64, u32_at(t + 4) as u64, u32_at(t + 8), u32_at(t + 12));
            let start = start + page * PAGE_SIZE;
            if tag != LAYER_REF_TAG || zero != 0 || start >= size || starts.last().is_some_and(|&last| start <= last) {
                break;
            }
            starts.push(start);
            table += 16;
        }
        if !starts.is_empty() {
            return Some(starts);
        }
    }
    None
}

/// time.strftime("%Y-%m-%dT%H:%M:%S") in local time.
pub fn local_timestamp() -> String {
    let (y, mo, d, h, mi, s) = local_time();
    format!("{y:04}-{mo:02}-{d:02}T{h:02}:{mi:02}:{s:02}")
}

#[cfg(windows)]
fn local_time() -> (u32, u32, u32, u32, u32, u32) {
    #[repr(C)]
    #[derive(Default)]
    struct SystemTime {
        year: u16,
        month: u16,
        day_of_week: u16,
        day: u16,
        hour: u16,
        minute: u16,
        second: u16,
        milliseconds: u16,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetLocalTime(time: *mut SystemTime);
    }
    let mut t = SystemTime::default();
    // SAFETY: GetLocalTime only writes the SYSTEMTIME it is given.
    unsafe { GetLocalTime(&mut t) };
    (t.year as u32, t.month as u32, t.day as u32, t.hour as u32, t.minute as u32, t.second as u32)
}

#[cfg(unix)]
fn local_time() -> (u32, u32, u32, u32, u32, u32) {
    #[repr(C)]
    struct Tm {
        sec: i32,
        min: i32,
        hour: i32,
        mday: i32,
        mon: i32,
        year: i32,
        wday: i32,
        yday: i32,
        isdst: i32,
        gmtoff: std::ffi::c_long,
        zone: *const std::ffi::c_char,
    }
    extern "C" {
        fn localtime_r(time: *const i64, out: *mut Tm) -> *mut Tm;
    }
    let now = super::util::unix_time();
    let mut tm = Tm { sec: 0, min: 0, hour: 0, mday: 1, mon: 0, year: 70, wday: 0, yday: 0, isdst: 0, gmtoff: 0, zone: std::ptr::null() };
    // SAFETY: localtime_r writes only the struct it is given.
    unsafe { localtime_r(&now, &mut tm) };
    ((tm.year + 1900) as u32, (tm.mon + 1) as u32, tm.mday as u32, tm.hour as u32, tm.min as u32, tm.sec as u32)
}

#[cfg(not(any(windows, unix)))]
fn local_time() -> (u32, u32, u32, u32, u32, u32) {
    // UTC: days since 1970 to a civil date
    let secs = super::util::unix_time();
    let days = secs.div_euclid(86400);
    let rem = secs.rem_euclid(86400) as u32;
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z.rem_euclid(146097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let y = (yoe + era * 400 + if m <= 2 { 1 } else { 0 }) as u32;
    (y, m, d, rem / 3600, rem / 60 % 60, rem % 60)
}
