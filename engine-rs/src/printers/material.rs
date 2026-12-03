//! Which resin a sliced file was made for, and whether it matches the resin in a printer
//! (resin_slicer/material_tags.py).
//!
//! * GOO keeps it in a fixed 32-byte ASCII field of the header (so long names are cut to 32).
//! * CTB v4/v5 keeps it in the resin-parameters block, which sits right after the CBD
//!   disclaimer text in the unencrypted part of the file.
//!
//! Names are compared loosely (case, spacing and punctuation are ignored), and a name cut to
//! GOO's 32 characters matches a longer name that starts the same.

use super::util::find;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

pub const GOO_RESIN_OFFSET: usize = 4 + 8 + 32 + 24 + 24 + 32 + 32; // version, magic, software, version, date, machine, profile
pub const GOO_FIELD: usize = 32;
pub const CTB_MAGICS: [u32; 3] = [0x12FD0086, 0x12FD0106, 0x12FD0107]; // CTB v2/v3, v4, v5 (encrypted)
const CTB_DISCLAIMER_HEAD: &[u8] = b"Layout and record format for the ctb and cbddlp file types";
const CTB_SCAN_BYTES: usize = 256 * 1024; // the disclaimer sits before the previews and layers

/// Path.suffix.lower(): the last ".xxx" of the file name ("" for ".ctb", "a." or no dot).
pub fn suffix_lower(path: &Path) -> String {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    match name.rfind('.') {
        Some(i) if i > 0 && i < name.len() - 1 => name[i..].to_lowercase(),
        _ => String::new(),
    }
}

pub(crate) fn read_head(path: &Path, limit: usize) -> Option<Vec<u8>> {
    let file = File::open(path).ok()?;
    let mut head = Vec::new();
    file.take(limit as u64).read_to_end(&mut head).ok()?;
    Some(head)
}

/// The resin name stored in a sliced CTB/GOO file, or None when it can't be told.
pub fn read_file_material(path: &Path) -> Option<String> {
    let head = read_head(path, CTB_SCAN_BYTES)?;
    let suffix = suffix_lower(path);
    if suffix == ".goo" || head.get(4..12) == Some(b"\x07\x00\x00\x00DLP\x00".as_slice()) {
        return goo_material(&head);
    }
    let magic = head.get(0..4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]));
    if suffix == ".ctb" || magic.is_some_and(|m| CTB_MAGICS.contains(&m)) {
        return ctb_material(&head, path);
    }
    None
}

/// bytes.split(b"\0", 1)[0].decode(..., "replace").strip(), or None when empty.
fn field_text(data: &[u8], ascii: bool) -> Option<String> {
    let end = data.iter().position(|&b| b == 0).unwrap_or(data.len());
    let raw = &data[..end];
    let text: String = if ascii {
        raw.iter().map(|&b| if b < 0x80 { b as char } else { '\u{FFFD}' }).collect()
    } else {
        String::from_utf8_lossy(raw).into_owned()
    };
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_string())
}

fn goo_material(head: &[u8]) -> Option<String> {
    let field = head.get(GOO_RESIN_OFFSET..GOO_RESIN_OFFSET + GOO_FIELD)?;
    field_text(field, true)
}

fn ctb_material(head: &[u8], path: &Path) -> Option<String> {
    let start = find(head, CTB_DISCLAIMER_HEAD, 0)?;
    // head.find(b".", head.find(b"sublicense", start)): a missing "sublicense" (-1) searches
    // from the last byte, as Python's negative start does.
    let from = match find(head, b"sublicense", start) {
        Some(at) => at,
        None => head.len().checked_sub(1)?,
    };
    let end = find(head, b".", from)?;
    let block = end + 1; // the resin block starts right after the disclaimer's final "."
    if block + 32 > head.len() {
        return None;
    }
    let u32_at = |at: usize| u32::from_le_bytes([head[at], head[at + 1], head[at + 2], head[at + 3]]);
    let size = u32_at(block + 20) as usize;
    let offset = u32_at(block + 24) as usize;
    if !(1..=256).contains(&size) {
        return None;
    }
    let data = if offset + size <= head.len() { head[offset..offset + size].to_vec() } else { read_at(path, offset as u64, size) };
    field_text(&data, false)
}

fn read_at(path: &Path, offset: u64, size: usize) -> Vec<u8> {
    let mut read = || -> std::io::Result<Vec<u8>> {
        let mut file = File::open(path)?;
        file.seek(SeekFrom::Start(offset))?;
        let mut out = Vec::new();
        file.take(size as u64).read_to_end(&mut out)?;
        Ok(out)
    };
    read().unwrap_or_default()
}

/// re.sub(r"[^a-z0-9+]+", " ", name.lower()).strip()
pub fn normalize_material(name: Option<&str>) -> String {
    let lower = name.unwrap_or("").to_lowercase();
    let mut out = String::with_capacity(lower.len());
    let mut in_gap = false;
    for c in lower.chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() || c == '+' {
            out.push(c);
            in_gap = false;
        } else if !in_gap {
            out.push(' ');
            in_gap = true;
        }
    }
    out.trim().to_string()
}

/// True/False when both are known; None when either is missing (can't tell).
pub fn materials_match(loaded: Option<&str>, job: Option<&str>) -> Option<bool> {
    let a = normalize_material(loaded);
    let b = normalize_material(job);
    if a.is_empty() || b.is_empty() {
        return None;
    }
    if a == b {
        return Some(true);
    }
    // GOO keeps only 32 characters: a cut-off name matches the full one it starts.
    let loaded = loaded.unwrap_or("").trim();
    let job = job.unwrap_or("").trim();
    let (short, full) = if job.chars().count() < loaded.chars().count() { (job, loaded) } else { (loaded, job) };
    if short.chars().count() == GOO_FIELD {
        let cut: String = full.chars().take(GOO_FIELD).collect();
        if normalize_material(Some(&cut)) == normalize_material(Some(short)) {
            return Some(true);
        }
    }
    Some(false)
}
