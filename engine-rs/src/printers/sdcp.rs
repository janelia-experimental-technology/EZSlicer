//! Elegoo's Smart Device Control Protocol v3 (Mars 5 Ultra, Saturn 4 Ultra): JSON over a
//! WebSocket on port 3030, files uploaded with chunked multipart POSTs to /uploadFile/upload.

use super::util::{
    equals_int, get_truthy, is_timeout, md5_hex, number, object_or_empty, os_error, os_error_text, py_repr, py_str,
    py_str_or_empty, random_bytes, truthy, unix_time, uuid4_hex,
};
use super::{probe, sdcp_port, PrinterStatus, Progress};
use crate::error::{EngineError, Result};
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::path::Path;
use std::time::{Duration, Instant};

pub const SDCP_CHUNK: usize = 1024 * 1024;
pub const SDCP_CMD_STATUS: i64 = 0;
pub const SDCP_CMD_ATTRIBUTES: i64 = 1;
pub const SDCP_CMD_START: i64 = 128;
pub const SDCP_CMD_PAUSE: i64 = 129;
pub const SDCP_CMD_STOP: i64 = 130;
pub const SDCP_CMD_RESUME: i64 = 131;
pub const SDCP_CMD_FILE_LIST: i64 = 258;
pub const SDCP_CMD_DELETE: i64 = 259;

fn machine_status(code: Option<&Value>) -> &'static str {
    // {0: "idle", 1: "printing", 2: "busy", 3: "busy", 4: "busy"}
    let names = [(0, "idle"), (1, "printing"), (2, "busy"), (3, "busy"), (4, "busy")];
    names.iter().find(|(n, _)| equals_int(code, *n)).map(|(_, s)| *s).unwrap_or("unknown")
}

fn print_status_label(code: Option<&Value>) -> Option<&'static str> {
    let names = [
        "Idle", "Homing", "Dropping", "Exposing", "Lifting", "Pausing", "Paused", "Stopping", "Stopped", "Complete",
        "Checking file",
    ];
    (0..names.len() as i64).find(|n| equals_int(code, *n)).map(|n| names[n as usize])
}

fn secs(s: f64) -> Duration {
    Duration::from_secs_f64(s.max(0.001))
}

fn connect_tcp(host: &str, port: u16, timeout: f64) -> std::io::Result<TcpStream> {
    // socket.create_connection: try each address in turn, keep the last error
    let mut last = None;
    for addr in (host, port).to_socket_addrs()? {
        match TcpStream::connect_timeout(&addr, secs(timeout)) {
            Ok(stream) => {
                stream.set_read_timeout(Some(secs(timeout)))?;
                stream.set_write_timeout(Some(secs(timeout)))?;
                return Ok(stream);
            }
            Err(e) => last = Some(e),
        }
    }
    Err(last.unwrap_or_else(|| std::io::Error::other("getaddrinfo returns an empty list")))
}

/// Minimal RFC 6455 client: text frames, ping/pong, close.
pub struct WebSocket {
    sock: TcpStream,
    buffer: Vec<u8>,
    closed: bool,
}

impl WebSocket {
    pub fn connect(host: &str, port: u16, path: &str, timeout: f64) -> Result<Self> {
        let mut sock = connect_tcp(host, port, timeout).map_err(os_error)?;
        let key = super::util::base64(&random_bytes(16));
        let request = format!(
            "GET {path} HTTP/1.1\r\nHost: {host}:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\
             Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
        );
        sock.write_all(request.as_bytes()).map_err(os_error)?;
        let mut response: Vec<u8> = Vec::new();
        let mut chunk = vec![0u8; 4096];
        let split = loop {
            if let Some(at) = super::util::find(&response, b"\r\n\r\n", 0) {
                break at;
            }
            let count = sock.read(&mut chunk).map_err(os_error)?;
            if count == 0 {
                return Err(EngineError::printer("WebSocket handshake closed early"));
            }
            response.extend_from_slice(&chunk[..count]);
        };
        let head = &response[..split];
        let buffer = response[split + 4..].to_vec();
        let first = match super::util::find(head, b"\r\n", 0) {
            Some(at) => &head[..at],
            None => head,
        };
        if super::util::find(first, b" 101 ", 0).is_none() {
            let line: String = head
                .split(|&b| b == b'\n' || b == b'\r')
                .next()
                .unwrap_or(b"")
                .iter()
                .map(|&b| b as char)
                .collect();
            return Err(EngineError::printer(format!("WebSocket upgrade refused: {line}")));
        }
        Ok(Self { sock, buffer, closed: false })
    }

    /// A client over an already-connected stream (for tests).
    pub fn from_stream(sock: TcpStream) -> Self {
        Self { sock, buffer: Vec::new(), closed: false }
    }

    pub fn close(&mut self) {
        if !self.closed {
            self.closed = true;
            let _ = self.send_frame(0x8, b"");
            let _ = self.sock.shutdown(std::net::Shutdown::Both);
        }
    }

    pub fn send_text(&mut self, text: &str) -> Result<()> {
        self.send_frame(0x1, text.as_bytes()).map_err(os_error)
    }

    fn send_frame(&mut self, opcode: u8, payload: &[u8]) -> std::io::Result<()> {
        let mut frame = vec![0x80 | opcode];
        let length = payload.len();
        if length < 126 {
            frame.push(0x80 | length as u8);
        } else if length < 65536 {
            frame.push(0x80 | 126);
            frame.extend_from_slice(&(length as u16).to_be_bytes());
        } else {
            frame.push(0x80 | 127);
            frame.extend_from_slice(&(length as u64).to_be_bytes());
        }
        let mask = random_bytes(4);
        frame.extend_from_slice(&mask);
        frame.extend(payload.iter().enumerate().map(|(i, b)| b ^ mask[i % 4]));
        self.sock.write_all(&frame)
    }

    fn read_exact(&mut self, count: usize) -> std::result::Result<Vec<u8>, ReadError> {
        let mut chunk = vec![0u8; 65536];
        while self.buffer.len() < count {
            match self.sock.read(&mut chunk) {
                Ok(0) => return Err(ReadError::Engine(EngineError::printer("Printer closed the connection"))),
                Ok(n) => self.buffer.extend_from_slice(&chunk[..n]),
                Err(e) if is_timeout(&e) => return Err(ReadError::Timeout),
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(ReadError::Engine(os_error(e))),
            }
        }
        let rest = self.buffer.split_off(count);
        Ok(std::mem::replace(&mut self.buffer, rest))
    }

    /// The next text message, or None when none arrives within `timeout` seconds.
    pub fn recv_text(&mut self, timeout: f64) -> Result<Option<String>> {
        self.sock.set_read_timeout(Some(secs(timeout))).map_err(os_error)?;
        match self.recv_message() {
            Ok(text) => Ok(Some(text)),
            Err(ReadError::Timeout) => Ok(None),
            Err(ReadError::Engine(e)) => Err(e),
        }
    }

    fn recv_message(&mut self) -> std::result::Result<String, ReadError> {
        let mut message: Vec<u8> = Vec::new();
        loop {
            let head = self.read_exact(2)?;
            let (first, second) = (head[0], head[1]);
            let opcode = first & 0x0F;
            let mut length = (second & 0x7F) as u64;
            if length == 126 {
                let b = self.read_exact(2)?;
                length = u16::from_be_bytes([b[0], b[1]]) as u64;
            } else if length == 127 {
                let b = self.read_exact(8)?;
                length = u64::from_be_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]]);
            }
            let mask = if second & 0x80 != 0 { self.read_exact(4)? } else { Vec::new() };
            let mut payload = self.read_exact(usize::try_from(length).unwrap_or(usize::MAX))?;
            if !mask.is_empty() {
                for (i, b) in payload.iter_mut().enumerate() {
                    *b ^= mask[i % 4];
                }
            }
            match opcode {
                0x9 => {
                    self.send_frame(0xA, &payload).map_err(|e| ReadError::Engine(os_error(e)))?;
                    continue;
                }
                0x8 => return Err(ReadError::Engine(EngineError::printer("Printer closed the connection"))),
                0x0..=0x2 => {
                    message.extend_from_slice(&payload);
                    if first & 0x80 != 0 {
                        return Ok(String::from_utf8_lossy(&message).into_owned());
                    }
                }
                _ => {}
            }
        }
    }
}

impl Drop for WebSocket {
    fn drop(&mut self) {
        self.close();
    }
}

enum ReadError {
    Timeout,
    Engine(EngineError),
}

pub struct SdcpPrinter {
    pub ip: String,
    pub timeout: f64,
    pub mainboard_id: String,
    ws: Option<WebSocket>,
    pub last_status: Value,
}

impl SdcpPrinter {
    pub fn new(ip: &str, mainboard_id: &str, timeout: f64) -> Result<Self> {
        let mainboard_id = if mainboard_id.is_empty() { probe(ip, 2.0)?.mainboard_id } else { mainboard_id.to_string() };
        Ok(Self { ip: ip.to_string(), timeout, mainboard_id, ws: None, last_status: json!({}) })
    }

    pub fn close(&mut self) {
        if let Some(mut ws) = self.ws.take() {
            ws.close();
        }
    }

    fn socket(&mut self) -> Result<&mut WebSocket> {
        if self.ws.is_none() {
            self.ws = Some(WebSocket::connect(&self.ip, sdcp_port(), "/websocket", self.timeout)?);
        }
        Ok(self.ws.as_mut().expect("connected above"))
    }

    fn has_status(&self) -> bool {
        self.last_status.as_object().is_some_and(|m| !m.is_empty())
    }

    pub fn request(&mut self, cmd: i64, data: Option<Value>, timeout: Option<f64>) -> Result<Value> {
        let request_id = uuid4_hex();
        let message = json!({
            "Id": uuid4_hex(),
            "Data": {
                "Cmd": cmd,
                "Data": data.unwrap_or_else(|| json!({})),
                "RequestID": request_id,
                "MainboardID": self.mainboard_id,
                "TimeStamp": unix_time(),
                "From": 0,
            },
            "Topic": format!("sdcp/request/{}", self.mainboard_id),
        });
        let wait = timeout.filter(|t| *t != 0.0).unwrap_or(self.timeout);
        let ws = self.socket()?;
        ws.send_text(&message.to_string())?;
        let deadline = Instant::now() + secs(wait);
        while Instant::now() < deadline {
            let remaining = deadline.saturating_duration_since(Instant::now()).as_secs_f64();
            let ws = self.socket()?;
            let Some(text) = ws.recv_text(remaining.max(0.05))? else { break };
            let Ok(message) = serde_json::from_str::<Value>(&text) else { continue };
            if !message.is_object() {
                continue;
            }
            let topic = message.get("Topic").map(py_str).unwrap_or_default();
            if topic.starts_with("sdcp/status/") {
                if let Some(status @ Value::Object(_)) = message.get("Status") {
                    self.last_status = status.clone();
                }
            }
            let body = object_or_empty(get_truthy(&message, "Data"));
            if topic.starts_with("sdcp/response/") && body.get("RequestID").and_then(Value::as_str) == Some(request_id.as_str()) {
                let result = object_or_empty(get_truthy(&body, "Data"));
                let ack = result.get("Ack").cloned().unwrap_or(json!(0));
                if !(ack.is_null() || equals_int(Some(&ack), 0)) {
                    return Err(EngineError::printer(format!("Printer rejected command {cmd} (Ack {})", py_str(&ack))));
                }
                return Ok(result);
            }
        }
        Err(EngineError::printer(format!("{} did not answer command {cmd}", self.ip)))
    }

    pub fn status(&mut self) -> Result<PrinterStatus> {
        self.request(SDCP_CMD_STATUS, None, None)?;
        // Status arrives as a pushed sdcp/status message; give it a moment.
        let deadline = Instant::now() + Duration::from_secs(2);
        while !self.has_status() && Instant::now() < deadline {
            let text = self.socket()?.recv_text(0.25)?;
            if let Some(text) = text.filter(|t| !t.is_empty()) {
                let Ok(message) = serde_json::from_str::<Value>(&text) else { continue };
                if let Some(status @ Value::Object(_)) = message.get("Status") {
                    self.last_status = status.clone();
                }
            }
        }
        Ok(sdcp_status_from_json(&self.last_status))
    }

    pub fn list_files(&mut self) -> Result<Vec<String>> {
        self.list_folder("/local/")
    }

    pub fn list_folder(&mut self, folder: &str) -> Result<Vec<String>> {
        let result = self.request(SDCP_CMD_FILE_LIST, Some(json!({ "Url": folder })), None)?;
        let files = get_truthy(&result, "FileList").and_then(Value::as_array).cloned().unwrap_or_default();
        Ok(files
            .iter()
            .filter(|item| item.is_object() && !equals_int(item.get("type"), 0))
            .map(|item| {
                let name = item.get("name").map(py_str).unwrap_or_default();
                name.rsplit('/').next().unwrap_or("").to_string()
            })
            .collect())
    }

    pub fn upload(&mut self, path: &Path, remote_name: &str, mut progress: Option<Progress>) -> Result<()> {
        let data = std::fs::read(path).map_err(os_error)?;
        let digest = md5_hex(&data);
        let upload_id = uuid4_hex();
        let mut offset = 0usize;
        while offset < data.len() || (offset == 0 && data.is_empty()) {
            let chunk = &data[offset..(offset + SDCP_CHUNK).min(data.len())];
            let fields = [
                ("S-File-MD5", digest.clone()),
                ("Check", "1".to_string()),
                ("Offset", offset.to_string()),
                ("Uuid", upload_id.clone()),
                ("TotalSize", data.len().to_string()),
            ];
            let (body, content_type) = multipart(&fields, "File", remote_name, chunk);
            let reply = http_post_json(&self.ip, sdcp_port(), "/uploadFile/upload", &body, &content_type, 60.0)
                .map_err(|e| EngineError::printer(format!("Upload to {} failed at byte {offset}: {e}", self.ip)))?;
            if !reply.get("success").is_some_and(truthy) {
                return Err(EngineError::printer(format!(
                    "Printer rejected upload chunk at byte {offset}: {}",
                    py_repr(&reply)
                )));
            }
            offset += chunk.len();
            if let Some(report) = progress.as_mut() {
                report(&format!("Uploading {remote_name}"), if data.is_empty() { 1.0 } else { offset as f64 / data.len() as f64 });
            }
            if data.is_empty() {
                break;
            }
        }
        wait_for_saved_file(
            &mut || self.list_files(),
            &mut |s| std::thread::sleep(Duration::from_secs_f64(s)),
            &upload_id,
            remote_name,
            progress,
            45.0,
        )
    }

    pub fn start_print(&mut self, remote_name: &str) -> Result<()> {
        self.request(SDCP_CMD_START, Some(json!({"Filename": format!("/local/{remote_name}"), "StartLayer": 0})), Some(10.0))
            .map(|_| ())
    }

    pub fn pause(&mut self) -> Result<()> {
        self.request(SDCP_CMD_PAUSE, None, None).map(|_| ())
    }

    pub fn resume(&mut self) -> Result<()> {
        self.request(SDCP_CMD_RESUME, None, None).map(|_| ())
    }

    pub fn stop(&mut self) -> Result<()> {
        self.request(SDCP_CMD_STOP, None, Some(10.0)).map(|_| ())
    }

    pub fn delete(&mut self, remote_name: &str) -> Result<()> {
        self.request(SDCP_CMD_DELETE, Some(json!({"FileList": [format!("/local/{remote_name}")], "FolderList": []})), None)
            .map(|_| ())
    }
}

impl Drop for SdcpPrinter {
    fn drop(&mut self) {
        self.close();
    }
}

/// The printer stores an upload as '<Uuid>_<name>', checks it, then renames it. Files that fail
/// the check (wrong format/resolution) are silently dropped. `sleep` is time.sleep (seconds).
pub fn wait_for_saved_file(
    list_files: &mut dyn FnMut() -> Result<Vec<String>>,
    sleep: &mut dyn FnMut(f64),
    upload_id: &str,
    remote_name: &str,
    mut progress: Option<Progress>,
    timeout: f64,
) -> Result<()> {
    let temp_name = format!("{upload_id}_{remote_name}");
    let deadline = Instant::now() + secs(timeout);
    let mut seen_temp = false;
    while Instant::now() < deadline {
        let files = list_files()?;
        let has = |name: &str| files.iter().any(|f| f == name);
        if has(remote_name) && !has(&temp_name) {
            return Ok(());
        }
        if has(&temp_name) {
            seen_temp = true;
            if let Some(report) = progress.as_mut() {
                report(&format!("Printer is checking {remote_name}"), 1.0);
            }
        } else if seen_temp {
            // Temp file vanished without the final name appearing: rejected.
            break;
        }
        sleep(1.0);
    }
    Err(EngineError::printer(format!(
        "The printer did not keep {remote_name}. It may have rejected the file \
         (check the machine profile's resolution and format match this printer)."
    )))
}

fn is_number(value: Option<&Value>) -> bool {
    matches!(value, Some(Value::Number(_)))
}

fn is_int(value: Option<&Value>) -> bool {
    matches!(value, Some(Value::Number(n)) if n.is_i64() || n.is_u64())
}

pub fn sdcp_status_from_json(status: &Value) -> PrinterStatus {
    if !truthy(status) || !status.is_object() {
        return PrinterStatus { state: "unknown".into(), detail: "No status reported".into(), ..Default::default() };
    }
    let current = status.get("CurrentStatus");
    let code = match current {
        Some(Value::Array(items)) if !items.is_empty() => items.first(),
        other => other,
    };
    let info = object_or_empty(get_truthy(status, "PrintInfo"));
    let print_code = info.get("Status");
    let layer = info.get("CurrentLayer");
    let total = info.get("TotalLayer");
    let progress = match (number(layer), number(total)) {
        (Some(l), Some(t)) if is_number(layer) && is_number(total) && t != 0.0 => Some(l / t),
        _ => None,
    };
    let mut state = machine_status(code);
    if state == "printing" && (equals_int(print_code, 5) || equals_int(print_code, 6)) {
        state = "paused";
    }
    let detail = if state == "printing" || state == "paused" {
        let label = print_status_label(print_code).unwrap_or("Printing");
        if total.is_some_and(truthy) {
            let show = |v: Option<&Value>| v.map(py_str).unwrap_or_else(|| "None".into());
            format!("{label} - layer {}/{}", show(layer), show(total))
        } else {
            label.to_string()
        }
    } else if state == "idle" {
        "Idle".to_string()
    } else {
        "Busy (file transfer or self-test)".to_string()
    };
    PrinterStatus {
        state: state.into(),
        detail,
        progress,
        current_layer: if is_int(layer) { layer.cloned() } else { None },
        total_layers: if is_int(total) { total.cloned() } else { None },
        filename: py_str_or_empty(&info, "Filename"),
        raw: json!({ "status": status }),
    }
}

/// A multipart/form-data body: the fields, then the file part.
pub fn multipart(fields: &[(&str, String)], file_field: &str, filename: &str, content: &[u8]) -> (Vec<u8>, String) {
    let boundary = format!("----EZSlicer{}", uuid4_hex());
    let mut body = Vec::with_capacity(content.len() + 1024);
    for (name, value) in fields {
        body.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n").as_bytes());
    }
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"{file_field}\"; filename=\"{filename}\"\r\n\
             Content-Type: application/octet-stream\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(content);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    (body, format!("multipart/form-data; boundary={boundary}"))
}

/// POST a body and parse the JSON reply (urllib.request.urlopen + json.loads(... or "{}")).
/// Errors read like Python's: "<urlopen error ...>", "HTTP Error 500: ...", "timed out".
fn http_post_json(host: &str, port: u16, path: &str, body: &[u8], content_type: &str, timeout: f64) -> std::result::Result<Value, String> {
    let mut sock = connect_tcp(host, port, timeout).map_err(|e| format!("<urlopen error {}>", os_error_text(&e)))?;
    let head = format!(
        "POST {path} HTTP/1.1\r\nHost: {host}:{port}\r\nAccept-Encoding: identity\r\nUser-Agent: EZSlicer\r\n\
         Content-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let send = |sock: &mut TcpStream| -> std::io::Result<()> {
        sock.write_all(head.as_bytes())?;
        sock.write_all(body)?;
        sock.flush()
    };
    send(&mut sock).map_err(|e| format!("<urlopen error {}>", os_error_text(&e)))?;
    let mut response = Vec::new();
    let mut chunk = vec![0u8; 65536];
    let header_end = loop {
        if let Some(at) = super::util::find(&response, b"\r\n\r\n", 0) {
            break at;
        }
        match sock.read(&mut chunk) {
            Ok(0) => return Err("Remote end closed connection without response".into()),
            Ok(n) => response.extend_from_slice(&chunk[..n]),
            Err(e) => return Err(os_error_text(&e)),
        }
    };
    let head_text = String::from_utf8_lossy(&response[..header_end]).into_owned();
    let mut rest = response[header_end + 4..].to_vec();
    let mut lines = head_text.split("\r\n");
    let status_line = lines.next().unwrap_or("");
    let mut parts = status_line.splitn(3, ' ');
    let _version = parts.next();
    let code: u16 = parts.next().and_then(|c| c.parse().ok()).ok_or_else(|| format!("BadStatusLine: {status_line}"))?;
    let reason = parts.next().unwrap_or("").to_string();
    let mut content_length: Option<usize> = None;
    let mut chunked = false;
    for line in lines {
        if let Some((name, value)) = line.split_once(':') {
            let (name, value) = (name.trim().to_ascii_lowercase(), value.trim());
            if name == "content-length" {
                content_length = value.parse().ok();
            } else if name == "transfer-encoding" && value.to_ascii_lowercase().contains("chunked") {
                chunked = true;
            }
        }
    }
    if !(200..300).contains(&code) {
        return Err(format!("HTTP Error {code}: {reason}"));
    }
    // read the rest of the body
    loop {
        if let Some(length) = content_length.filter(|_| !chunked) {
            if rest.len() >= length {
                rest.truncate(length);
                break;
            }
        }
        if chunked && super::util::find(&rest, b"0\r\n\r\n", 0).is_some() && dechunk(&rest).is_some() {
            break;
        }
        match sock.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => rest.extend_from_slice(&chunk[..n]),
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(os_error_text(&e)),
        }
    }
    let data = if chunked { dechunk(&rest).ok_or("IncompleteRead")? } else { rest };
    let text = String::from_utf8_lossy(&data).into_owned();
    let text = if text.is_empty() { "{}".to_string() } else { text };
    serde_json::from_str::<Value>(&text).map_err(|e| e.to_string())
}

/// A complete chunked body, decoded; None while incomplete.
fn dechunk(data: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut at = 0;
    loop {
        let line_end = super::util::find(data, b"\r\n", at)?;
        let size_text = String::from_utf8_lossy(&data[at..line_end]);
        let size = usize::from_str_radix(size_text.split(';').next().unwrap_or("").trim(), 16).ok()?;
        at = line_end + 2;
        if size == 0 {
            return Some(out);
        }
        if at.checked_add(size)? + 2 > data.len() {
            return None;
        }
        out.extend_from_slice(&data[at..at + size]);
        at += size + 2;
    }
}
