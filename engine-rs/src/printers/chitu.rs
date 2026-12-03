//! The older ChiTu "CBD" LAN protocol (Elegoo Jupiter, Saturn, Mars 2/3): G-code style text
//! commands over UDP port 3000. Files are written with M28 <name>, then binary chunks framed as
//! `payload | offset (uint32 LE) | XOR of payload+offset (1 byte) | 0x83`, each acknowledged with
//! `ok`, then M29 (`Done saving file!`).

use super::util::{is_timeout, leading_digits, os_error};
use super::{chitu_port, sent_files, PrinterStatus, Progress};
use crate::error::{EngineError, Result};
use serde_json::{json, Map, Value};
use std::net::{SocketAddr, ToSocketAddrs, UdpSocket};
use std::path::Path;
use std::time::{Duration, Instant};

pub const CHITU_CHUNK: usize = 1280; // protocol doc recommends <= 256 * 5 bytes per packet
/// How long to wait for the "ok" that follows a ChiTu "Error:" line.
pub const ERROR_TRAILER_S: f64 = 0.5;

pub fn chitu_frame(chunk: &[u8], offset: u32) -> Vec<u8> {
    let mut body = chunk.to_vec();
    body.extend_from_slice(&offset.to_le_bytes());
    let check = body.iter().fold(0u8, |acc, b| acc ^ b);
    body.push(check);
    body.push(0x83);
    body
}

fn is_final(line: &str) -> bool {
    line.starts_with("ok") || line.starts_with("Error")
}

fn expect_ok(lines: &[String], action: &str) -> Result<()> {
    if lines.iter().any(|l| l.starts_with("Error")) || !lines.iter().any(|l| l.starts_with("ok")) {
        return Err(EngineError::printer(format!("Printer could not {action}: {}", lines.join(" "))));
    }
    Ok(())
}

pub(crate) fn resolve_v4(host: &str, port: u16) -> std::io::Result<SocketAddr> {
    let mut addrs = (host, port).to_socket_addrs()?;
    addrs.find(SocketAddr::is_ipv4).ok_or_else(|| {
        std::io::Error::other("[Errno 11001] getaddrinfo failed")
    })
}

fn secs(s: f64) -> Duration {
    Duration::from_secs_f64(s.max(0.001))
}

pub struct ChituPrinter {
    pub ip: String,
    pub timeout: f64,
    // The board ties its session to our source port, so keep one socket.
    sock: UdpSocket,
}

impl ChituPrinter {
    pub fn new(ip: &str, timeout: f64) -> Result<Self> {
        let sock = UdpSocket::bind("0.0.0.0:0").map_err(os_error)?;
        sock.set_read_timeout(Some(secs(timeout))).map_err(os_error)?;
        Ok(Self { ip: ip.to_string(), timeout, sock })
    }

    fn target(&self) -> Result<SocketAddr> {
        resolve_v4(&self.ip, chitu_port()).map_err(os_error)
    }

    fn send_raw(&self, data: &[u8]) -> Result<()> {
        let target = self.target()?;
        self.sock.send_to(data, target).map_err(os_error)?;
        Ok(())
    }

    fn recv_lines(&self, until: &dyn Fn(&[String]) -> bool, timeout: f64) -> Result<Vec<String>> {
        let mut lines: Vec<String> = Vec::new();
        let deadline = Instant::now() + secs(timeout);
        let mut buffer = vec![0u8; 65535];
        while Instant::now() < deadline {
            let remaining = deadline.saturating_duration_since(Instant::now()).as_secs_f64();
            self.sock.set_read_timeout(Some(secs(remaining.max(0.05)))).map_err(os_error)?;
            let count = match self.sock.recv_from(&mut buffer) {
                Ok((count, _)) => count,
                Err(e) if is_timeout(&e) => break,
                Err(e) => return Err(os_error(e)),
            };
            let text = String::from_utf8_lossy(&buffer[..count]).replace('\r', "");
            for line in text.split('\n') {
                let line = line.trim();
                if !line.is_empty() {
                    lines.push(line.to_string());
                }
            }
            if until(&lines) {
                break;
            }
        }
        Ok(lines)
    }

    /// Send a command; return reply lines up to and including the final ok/Error
    /// (or until `done` says the reply is complete).
    pub fn command(&self, text: &str, timeout: Option<f64>, done: Option<&dyn Fn(&[String]) -> bool>) -> Result<Vec<String>> {
        self.flush();
        self.send_raw(text.as_bytes())?;
        let default_done = |got: &[String]| got.iter().any(|l| is_final(l));
        let until: &dyn Fn(&[String]) -> bool = match done {
            Some(f) => f,
            None => &default_done,
        };
        let timeout = timeout.filter(|t| *t != 0.0).unwrap_or(self.timeout);
        let mut lines = self.recv_lines(until, timeout)?;
        if lines.is_empty() {
            let word = text.split_whitespace().next().unwrap_or("");
            return Err(EngineError::printer(format!("{} did not answer {word}", self.ip)));
        }
        if !lines.iter().any(|l| l.starts_with("ok")) {
            // The board follows an "Error:..." line with its own "ok N:0", sometimes in a later
            // packet. Read it now: left in the socket, it would be taken as the next command's
            // answer (an empty file list, so a send could overwrite a file already there).
            let more = self.recv_lines(&|got: &[String]| got.iter().any(|l| l.starts_with("ok")), ERROR_TRAILER_S)?;
            lines.extend(more);
        }
        Ok(lines)
    }

    fn flush(&self) {
        let mut buffer = vec![0u8; 65535];
        if self.sock.set_nonblocking(true).is_ok() {
            while self.sock.recv_from(&mut buffer).is_ok() {}
            let _ = self.sock.set_nonblocking(false);
        }
        let _ = self.sock.set_read_timeout(Some(secs(self.timeout)));
    }

    pub fn status(&self) -> Result<PrinterStatus> {
        let lines = self.command("M4000", None, None)?;
        let line = lines.iter().find(|l| l.starts_with("ok") && l.contains("D:")).cloned().unwrap_or_default();
        let mut raw = Map::new();
        raw.insert("m4000".into(), json!(line));
        let Some((position, total, paused)) = parse_d_field(&line) else {
            let detail = if line.is_empty() { lines.join(" ") } else { line };
            return Ok(PrinterStatus { state: "unknown".into(), detail, raw: Value::Object(raw), ..Default::default() });
        };
        let printing = self.command("M27", None, None)?;
        raw.insert("m27".into(), json!(printing));
        if printing.iter().any(|l| l.to_lowercase().contains("not printing")) || total == 0 {
            return Ok(PrinterStatus { state: "idle".into(), detail: "Idle".into(), raw: Value::Object(raw), ..Default::default() });
        }
        let mut progress = position as f64 / total as f64;
        let (state, label) = if paused == 1 { ("paused", "Paused") } else { ("printing", "Printing") };
        // The board doesn't say which file: one this PC sent it, of the size it's printing, is that
        // file, and its layer table says which layer that byte is in (sent_files).
        let size = u64::try_from(total).ok();
        if let Some(sent) = size.and_then(|size| sent_files::lookup(&self.ip, size)) {
            let layer = sent_files::layer_at(&sent, u64::try_from(position).unwrap_or(u64::MAX));
            let layers = sent.get("layers").and_then(Value::as_u64).filter(|n| *n != 0);
            let detail = match (layer, layers) {
                (Some(layer), Some(layers)) => {
                    progress = layer as f64 / layers as f64;
                    format!("{label} - layer {layer}/{layers}")
                }
                _ => format!("{label} {:.0}%", progress * 100.0),
            };
            raw.insert(
                "sentFile".into(),
                json!({"name": sent.get("name").cloned().unwrap_or(Value::Null), "sentAt": sent.get("sentAt").cloned().unwrap_or(Value::Null)}),
            );
            return Ok(PrinterStatus {
                state: state.into(),
                detail,
                progress: Some(progress),
                current_layer: layer.map(Value::from),
                total_layers: layers.map(Value::from),
                filename: super::util::py_str_or_empty(&sent, "name"),
                raw: Value::Object(raw),
            });
        }
        Ok(PrinterStatus {
            state: state.into(),
            detail: format!("{label} {:.0}%", progress * 100.0),
            progress: Some(progress),
            raw: Value::Object(raw),
            ..Default::default()
        })
    }

    pub fn list_files(&self) -> Result<Vec<String>> {
        // The list ends "End file list" then "ok L:<count>". Wait for that, and read only what
        // follows "Begin file list": a stray earlier reply must not pass for an empty list, or a
        // send could overwrite a file already on the printer.
        fn ended(got: &[String]) -> bool {
            got.iter().any(|l| l == "End file list" || l.starts_with("ok L:"))
        }
        let mut lines = self.command("M20", Some(6.0), Some(&ended))?;
        if let Some(at) = lines.iter().position(|l| l == "Begin file list") {
            lines.drain(..at);
        } else if !ended(&lines) {
            return Err(EngineError::printer(format!("{} didn't send its file list", self.ip)));
        }
        let mut names = Vec::new();
        for line in &lines {
            if line == "Begin file list" || line == "End file list" || is_final(line) {
                continue;
            }
            // "<name> <size>" - the size field is not reliable on these boards.
            names.push(match line.rsplit_once(' ') {
                Some((name, size)) if !size.is_empty() && size.bytes().all(|b| b.is_ascii_digit()) => name.to_string(),
                _ => line.clone(),
            });
        }
        Ok(names.into_iter().filter(|n| n != "System Volume Information").collect())
    }

    pub fn upload(&self, path: &Path, remote_name: &str, progress: Option<Progress>) -> Result<()> {
        let data = std::fs::read(path).map_err(os_error)?;
        let reply = self.command(&format!("M28 {remote_name}"), Some(4.0), None)?;
        if !reply.iter().any(|l| l.starts_with("ok")) {
            return Err(EngineError::printer(format!("Printer refused the upload: {}", reply.join(" "))));
        }
        if let Err(error) = self.write_frames(&data, remote_name, progress) {
            // Close the half-written file so the board isn't left mid-write.
            match self.command("M29", Some(4.0), None) {
                Err(other) if other.code != "printer_error" => return Err(other),
                _ => {}
            }
            return Err(error);
        }
        let done = self.command("M29", Some(8.0), None)?;
        if !done.iter().any(|l| l.contains("Done saving")) {
            return Err(EngineError::printer(format!("Printer did not confirm the saved file: {}", done.join(" "))));
        }
        Ok(())
    }

    fn write_frames(&self, data: &[u8], remote_name: &str, mut progress: Option<Progress>) -> Result<()> {
        let mut offset = 0usize;
        let mut retries = 0u32;
        let mut last_report: Option<Instant> = None;
        let acked = |got: &[String]| got.iter().any(|l| l.starts_with("ok") || l.starts_with("resend") || l.starts_with("Error"));
        while offset < data.len() {
            let chunk = &data[offset..(offset + CHITU_CHUNK).min(data.len())];
            self.send_raw(&chitu_frame(chunk, offset as u32))?;
            let lines = self.recv_lines(&acked, 3.0)?;
            let resend = lines.iter().find(|l| l.starts_with("resend"));
            if let Some(error) = lines.iter().find(|l| l.starts_with("Error")) {
                return Err(EngineError::printer(format!("Printer write failed at byte {offset}: {error}")));
            }
            if let Some(resend) = resend {
                if let Some(number) = first_number(resend) {
                    offset = usize::try_from(number).unwrap_or(usize::MAX);
                }
                retries += 1;
            } else if lines.iter().any(|l| l.starts_with("ok")) {
                offset += chunk.len();
                retries = 0;
            } else {
                retries += 1;
            }
            if retries > 8 {
                return Err(EngineError::printer(format!("Upload stalled at byte {offset} after repeated retries")));
            }
            if let Some(report) = progress.as_mut() {
                if last_report.is_none_or(|t| t.elapsed().as_secs_f64() > 0.25) || offset >= data.len() {
                    last_report = Some(Instant::now());
                    let fraction = if data.is_empty() { 1.0 } else { offset as f64 / data.len() as f64 };
                    report(&format!("Uploading {remote_name}"), fraction);
                }
            }
        }
        Ok(())
    }

    pub fn start_print(&self, remote_name: &str) -> Result<()> {
        expect_ok(&self.command(&format!("M6030 ':{remote_name}'"), Some(6.0), None)?, "start the print")
    }

    pub fn pause(&self) -> Result<()> {
        expect_ok(&self.command("M25", None, None)?, "pause")
    }

    pub fn resume(&self) -> Result<()> {
        expect_ok(&self.command("M24", None, None)?, "resume")
    }

    pub fn stop(&self) -> Result<()> {
        expect_ok(&self.command("M33", Some(6.0), None)?, "stop")
    }

    pub fn delete(&self, remote_name: &str) -> Result<()> {
        expect_ok(&self.command(&format!("M30 {remote_name}"), Some(4.0), None)?, "delete the file")
    }
}

/// re.findall(r"\d+", text)[0]
fn first_number(text: &str) -> Option<u128> {
    let start = text.find(|c: char| c.is_ascii_digit())?;
    leading_digits(&text[start..]).map(|(n, _)| n)
}

/// re.search(r"D:(\d+)/(\d+)/(\d+)", line)
fn parse_d_field(line: &str) -> Option<(u128, u128, u128)> {
    let mut from = 0;
    while let Some(at) = line[from..].find("D:") {
        let start = from + at + 2;
        let rest = &line[start..];
        let parsed = (|| {
            let (a, n1) = leading_digits(rest)?;
            let rest = rest[n1..].strip_prefix('/')?;
            let (b, n2) = leading_digits(rest)?;
            let rest = rest[n2..].strip_prefix('/')?;
            let (c, _) = leading_digits(rest)?;
            Some((a, b, c))
        })();
        if parsed.is_some() {
            return parsed;
        }
        from = from + at + 1;
    }
    None
}
