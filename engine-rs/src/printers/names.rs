//! Printer-side file names (network_printers.remote_filename / unique_name).

use crate::error::{EngineError, Result};

/// ChiTu firmware truncates long network-written names; ChituBox keeps 25 chars of stem.
pub const CHITU_MAX_STEM: usize = 25;

/// os.path.splitext: split at the last dot unless everything before it is dots.
pub fn splitext(name: &str) -> (String, String) {
    let chars: Vec<char> = name.chars().collect();
    let sep = chars.iter().rposition(|&c| c == '/' || c == '\\').map(|i| i as isize).unwrap_or(-1);
    if let Some(dot) = chars.iter().rposition(|&c| c == '.') {
        if dot as isize > sep {
            let first = (sep + 1) as usize;
            if chars[first..dot].iter().any(|&c| c != '.') {
                return (chars[..dot].iter().collect(), chars[dot..].iter().collect());
            }
        }
    }
    (name.to_string(), String::new())
}

fn strip_chars<'a>(text: &'a str, set: &[char]) -> &'a str {
    text.trim_matches(|c| set.contains(&c))
}

/// Printer-safe file name: ASCII, no path characters, ChiTu stem <= 25.
pub fn remote_filename(local_name: &str, protocol: &str) -> String {
    let replaced = local_name.replace('\\', "/");
    let trimmed = replaced.trim_end_matches('/');
    let base = trimmed.rsplit('/').next().unwrap_or("");
    let base = base.rsplit(':').next().unwrap_or("");
    let (stem, ext) = if base.starts_with('.') && base.matches('.').count() == 1 {
        (String::new(), base.to_string())
    } else {
        splitext(base)
    };
    // re.sub(r"[^A-Za-z0-9 _.\-()]+", "_", stem).strip(" ._") or "print"
    let mut clean = String::new();
    let mut in_bad = false;
    for c in stem.chars() {
        if c.is_ascii_alphanumeric() || " _.-()".contains(c) {
            clean.push(c);
            in_bad = false;
        } else if !in_bad {
            clean.push('_');
            in_bad = true;
        }
    }
    let mut stem = strip_chars(&clean, &[' ', '.', '_']).to_string();
    if stem.is_empty() {
        stem = "print".into();
    }
    let ext: String = ext.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '.').collect::<String>().to_lowercase();
    if protocol == "chitu" {
        let cut: String = stem.chars().take(CHITU_MAX_STEM).collect();
        stem = cut.trim_end_matches([' ', '.', '_']).to_string();
        if stem.is_empty() {
            stem = "print".into();
        }
    } else {
        stem = stem.chars().take(80).collect();
    }
    stem + &ext
}

/// Never overwrite a file already on the printer: add -2, -3, ... instead.
pub fn unique_name(name: &str, existing: &[String], protocol: &str) -> Result<String> {
    let taken: std::collections::HashSet<String> = existing.iter().map(|item| item.to_lowercase()).collect();
    if !taken.contains(&name.to_lowercase()) {
        return Ok(name.to_string());
    }
    let (stem, ext) = splitext(name);
    for index in 2..1000 {
        let suffix = format!("-{index}");
        let base: String = if protocol == "chitu" {
            stem.chars().take(CHITU_MAX_STEM.saturating_sub(suffix.len())).collect()
        } else {
            stem.clone()
        };
        let candidate = format!("{base}{suffix}{ext}");
        if !taken.contains(&candidate.to_lowercase()) {
            return Ok(candidate);
        }
    }
    Err(EngineError::printer(format!("Too many files named like {name} on the printer")))
}
