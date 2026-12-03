//! Network printer support for Wi-Fi/LAN resin printers (resin_slicer/network_printers.py,
//! material_tags.py, sent_files.py and engine.py's printer routes).
//!
//! Two protocols cover the Elegoo/ChiTu printers this slicer targets:
//!
//! * `chitu` - the older ChiTu "CBD" LAN protocol (Elegoo Jupiter, Saturn, Mars 2/3). G-code
//!   style text commands over UDP port 3000 ([`chitu`]).
//! * `sdcp` - Elegoo's Smart Device Control Protocol v3 (Mars 5 Ultra, Saturn 4 Ultra). JSON
//!   over a WebSocket on port 3030, files uploaded with chunked multipart POSTs ([`sdcp`]).
//!
//! Both answer the same UDP discovery probe (`M99999` to port 3000): ChiTu boards reply with a
//! text line, SDCP boards with JSON.
//!
//! The route functions ([`discover`], [`status`], [`status_all`], [`control`], [`send`],
//! [`file_material`]) take the request body and answer the same JSON messages as engine.py, with
//! its error codes: printer_error / unreachable (502), material_mismatch (409, details
//! fileMaterial / loadedMaterial), invalid_request (400). One call at a time per printer IP.

pub mod chitu;
pub mod material;
pub mod names;
pub mod sdcp;
pub mod sent_files;
pub mod util;

pub use chitu::{chitu_frame, ChituPrinter};
pub use material::{normalize_material, materials_match, read_file_material};
pub use names::{remote_filename, unique_name, CHITU_MAX_STEM};
pub use sdcp::{multipart, sdcp_status_from_json, wait_for_saved_file, SdcpPrinter, WebSocket};
pub use sent_files::read_layer_starts;

use crate::error::{EngineError, Result};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::net::UdpSocket;
use std::path::Path;
use std::sync::atomic::{AtomicU16, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use util::{get_truthy, is_timeout, os_error, py_repr, py_str, py_str_or_empty, truthy};

pub const DISCOVERY_PORT: u16 = 3000;
pub const CHITU_PORT: u16 = 3000;
pub const SDCP_PORT: u16 = 3030;

/// File types each protocol's printers read. ChiTu boards (e.g. the original Elegoo Jupiter)
/// only accept (encrypted) CTB; SDCP printers read GOO and CTB.
pub fn protocol_formats(protocol: &str) -> &'static [&'static str] {
    if protocol == "chitu" {
        &[".ctb"]
    } else {
        &[".goo", ".ctb"]
    }
}

static DISCOVERY_PORT_NOW: AtomicU16 = AtomicU16::new(DISCOVERY_PORT);
static CHITU_PORT_NOW: AtomicU16 = AtomicU16::new(CHITU_PORT);
static SDCP_PORT_NOW: AtomicU16 = AtomicU16::new(SDCP_PORT);

pub(crate) fn discovery_port() -> u16 {
    DISCOVERY_PORT_NOW.load(Ordering::Relaxed)
}
pub(crate) fn chitu_port() -> u16 {
    CHITU_PORT_NOW.load(Ordering::Relaxed)
}
pub(crate) fn sdcp_port() -> u16 {
    SDCP_PORT_NOW.load(Ordering::Relaxed)
}

/// Point the protocols at other ports (tests with fake printers on 127.0.0.1; the Python
/// tests patch CHITU_PORT the same way). Process-wide.
#[doc(hidden)]
pub fn set_ports_for_tests(discovery: u16, chitu: u16, sdcp: u16) {
    DISCOVERY_PORT_NOW.store(discovery, Ordering::Relaxed);
    CHITU_PORT_NOW.store(chitu, Ordering::Relaxed);
    SDCP_PORT_NOW.store(sdcp, Ordering::Relaxed);
}

/// Upload progress: (message, fraction 0..1).
pub type Progress<'a> = &'a mut dyn FnMut(&str, f64);

#[derive(Debug, Clone, PartialEq)]
pub struct PrinterInfo {
    pub ip: String,
    /// "chitu" | "sdcp"
    pub protocol: String,
    pub name: String,
    pub model: String,
    pub firmware: String,
    pub mainboard_id: String,
    pub mac: String,
}

impl PrinterInfo {
    pub fn to_json(&self) -> Value {
        json!({
            "ip": self.ip,
            "protocol": self.protocol,
            "name": self.name,
            "model": self.model,
            "firmware": self.firmware,
            "mainboard_id": self.mainboard_id,
            "mac": self.mac,
        })
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct PrinterStatus {
    /// idle | printing | paused | busy | unknown
    pub state: String,
    pub detail: String,
    /// 0..1 when printing
    pub progress: Option<f64>,
    pub current_layer: Option<Value>,
    pub total_layers: Option<Value>,
    pub filename: String,
    pub raw: Value,
}

impl Default for PrinterStatus {
    fn default() -> Self {
        Self {
            state: "unknown".into(),
            detail: String::new(),
            progress: None,
            current_layer: None,
            total_layers: None,
            filename: String::new(),
            raw: Value::Object(Map::new()),
        }
    }
}

impl PrinterStatus {
    pub fn to_json(&self) -> Value {
        json!({
            "state": self.state,
            "detail": self.detail,
            "progress": self.progress,
            "current_layer": self.current_layer,
            "total_layers": self.total_layers,
            "filename": self.filename,
            "raw": self.raw,
        })
    }
}

// --------------------------------------------------------------------------
// Discovery
// --------------------------------------------------------------------------

/// re.findall(r"(MAC|IP|VER|ID|NAME):(\S+)", text) into a dict (later keys win).
fn chitu_fields(text: &str) -> HashMap<&'static str, String> {
    const KEYS: [&str; 5] = ["MAC", "IP", "VER", "ID", "NAME"];
    let mut fields = HashMap::new();
    let mut at = 0;
    while at < text.len() {
        let rest = &text[at..];
        let hit = KEYS.iter().find_map(|key| {
            let value = rest.strip_prefix(key)?.strip_prefix(':')?;
            let len: usize = value.chars().take_while(|c| !c.is_whitespace()).map(char::len_utf8).sum();
            (len > 0).then(|| (*key, &value[..len], key.len() + 1 + len))
        });
        match hit {
            Some((key, value, used)) => {
                fields.insert(key, value.to_string());
                at += used;
            }
            None => at += rest.chars().next().map(char::len_utf8).unwrap_or(1),
        }
    }
    fields
}

pub fn parse_discovery_reply(data: &[u8], source_ip: &str) -> Option<PrinterInfo> {
    let decoded = String::from_utf8_lossy(data);
    let text = decoded.trim();
    if text.starts_with('{') {
        let payload: Value = serde_json::from_str(text).ok()?;
        let info = match get_truthy(&payload, "Data") {
            None => return None, // {} has no MainboardID
            Some(v @ Value::Object(_)) => v,
            Some(_) => return None,
        };
        if !info.get("MainboardID").is_some_and(truthy) {
            return None;
        }
        let name = get_truthy(info, "Name").or_else(|| get_truthy(info, "MachineName")).map(py_str).unwrap_or_default();
        return Some(PrinterInfo {
            ip: get_truthy(info, "MainboardIP").map(py_str).unwrap_or_else(|| source_ip.to_string()),
            protocol: "sdcp".into(),
            name,
            model: py_str_or_empty(info, "MachineName"),
            firmware: py_str_or_empty(info, "FirmwareVersion"),
            mainboard_id: info.get("MainboardID").map(py_str).unwrap_or_default(),
            mac: String::new(),
        });
    }
    if text.starts_with("ok") && text.contains("MAC:") {
        let mut fields = chitu_fields(text);
        let ip = fields.remove("IP").unwrap_or_else(|| source_ip.to_string());
        let mut take = |key: &str| fields.remove(key).unwrap_or_default();
        return Some(PrinterInfo {
            ip,
            protocol: "chitu".into(),
            name: take("NAME"),
            model: String::new(),
            firmware: take("VER"),
            mainboard_id: take("ID"),
            mac: take("MAC"),
        });
    }
    None
}

fn ip_sort_key(ip: &str) -> Vec<(usize, String)> {
    // tuple(int(part) for part in ip.split(".") if part.isdigit()), compared as numbers
    ip.split('.')
        .filter(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
        .map(|part| {
            let digits = part.trim_start_matches('0');
            (digits.len(), digits.to_string())
        })
        .collect()
}

/// Probe for printers. `targets` are unicast IPs to ask directly (broadcasts are often filtered
/// between subnets).
pub fn discover_printers(targets: &[String], timeout: f64, broadcast: bool) -> Result<Vec<PrinterInfo>> {
    let sock = UdpSocket::bind("0.0.0.0:0").map_err(os_error)?;
    sock.set_broadcast(true).map_err(os_error)?;
    sock.set_read_timeout(Some(Duration::from_millis(250))).map_err(os_error)?;
    let mut destinations: Vec<String> = targets.to_vec();
    if broadcast {
        destinations.push("255.255.255.255".into());
    }
    for ip in &destinations {
        if let Ok(addr) = chitu::resolve_v4(ip, discovery_port()) {
            let _ = sock.send_to(b"M99999", addr);
        }
    }
    let mut found: Vec<PrinterInfo> = Vec::new();
    let deadline = Instant::now() + Duration::from_secs_f64(timeout.max(0.0));
    let mut buffer = vec![0u8; 65535];
    while Instant::now() < deadline {
        let (count, source) = match sock.recv_from(&mut buffer) {
            Ok(got) => got,
            Err(e) if is_timeout(&e) => continue,
            Err(_) => break, // as Python: any other OSError (e.g. Windows' UDP reset) ends the wait
        };
        if let Some(info) = parse_discovery_reply(&buffer[..count], &source.ip().to_string()) {
            match found.iter_mut().find(|item| item.ip == info.ip) {
                Some(slot) => *slot = info,
                None => found.push(info),
            }
        }
    }
    found.sort_by_key(|item| ip_sort_key(&item.ip));
    Ok(found)
}

pub fn probe(ip: &str, timeout: f64) -> Result<PrinterInfo> {
    let printers = discover_printers(&[ip.to_string()], timeout, false)?;
    if let Some(printer) = printers.iter().find(|p| p.ip == ip) {
        return Ok(printer.clone());
    }
    if let Some(printer) = printers.into_iter().next() {
        return Ok(printer);
    }
    Err(EngineError::printer(format!(
        "No printer answered at {ip}. Check the IP and that the printer's network is on."
    )))
}

// --------------------------------------------------------------------------
// Facade
// --------------------------------------------------------------------------

pub enum Client {
    Chitu(ChituPrinter),
    Sdcp(SdcpPrinter),
}

impl Client {
    pub fn protocol(&self) -> &'static str {
        match self {
            Client::Chitu(_) => "chitu",
            Client::Sdcp(_) => "sdcp",
        }
    }
    pub fn ip(&self) -> &str {
        match self {
            Client::Chitu(c) => &c.ip,
            Client::Sdcp(c) => &c.ip,
        }
    }
    pub fn status(&mut self) -> Result<PrinterStatus> {
        match self {
            Client::Chitu(c) => c.status(),
            Client::Sdcp(c) => c.status(),
        }
    }
    pub fn list_files(&mut self) -> Result<Vec<String>> {
        match self {
            Client::Chitu(c) => c.list_files(),
            Client::Sdcp(c) => c.list_files(),
        }
    }
    pub fn upload(&mut self, path: &Path, remote_name: &str, progress: Option<Progress>) -> Result<()> {
        match self {
            Client::Chitu(c) => c.upload(path, remote_name, progress),
            Client::Sdcp(c) => c.upload(path, remote_name, progress),
        }
    }
    pub fn start_print(&mut self, remote_name: &str) -> Result<()> {
        match self {
            Client::Chitu(c) => c.start_print(remote_name),
            Client::Sdcp(c) => c.start_print(remote_name),
        }
    }
    pub fn pause(&mut self) -> Result<()> {
        match self {
            Client::Chitu(c) => c.pause(),
            Client::Sdcp(c) => c.pause(),
        }
    }
    pub fn resume(&mut self) -> Result<()> {
        match self {
            Client::Chitu(c) => c.resume(),
            Client::Sdcp(c) => c.resume(),
        }
    }
    pub fn stop(&mut self) -> Result<()> {
        match self {
            Client::Chitu(c) => c.stop(),
            Client::Sdcp(c) => c.stop(),
        }
    }
    pub fn delete(&mut self, remote_name: &str) -> Result<()> {
        match self {
            Client::Chitu(c) => c.delete(remote_name),
            Client::Sdcp(c) => c.delete(remote_name),
        }
    }
}

pub fn connect(printer: &Value) -> Result<Client> {
    let ip = py_str_or_empty(printer, "ip").trim().to_string();
    if ip.is_empty() {
        return Err(EngineError::printer("Printer has no IP address"));
    }
    let mut protocol = py_str_or_empty(printer, "protocol").to_lowercase();
    let mut mainboard_id = get_truthy(printer, "mainboardId")
        .or_else(|| get_truthy(printer, "mainboard_id"))
        .map(py_str)
        .unwrap_or_default();
    if protocol != "chitu" && protocol != "sdcp" {
        let info = probe(&ip, 2.0)?;
        protocol = info.protocol;
        mainboard_id = info.mainboard_id;
    }
    if protocol == "chitu" {
        return Ok(Client::Chitu(ChituPrinter::new(&ip, 2.0)?));
    }
    Ok(Client::Sdcp(SdcpPrinter::new(&ip, &mainboard_id, 5.0)?))
}

pub fn material_mismatch(file_material: &str, loaded_material: &str) -> EngineError {
    EngineError::new(
        "material_mismatch",
        format!(
            "This file was sliced for {file_material}, but {loaded_material} is loaded in the printer. \
             Re-slice with the loaded resin's profile, or change the printer's loaded material."
        ),
    )
    .with_details(json!({ "fileMaterial": file_material, "loadedMaterial": loaded_material }))
}

/// Upload a sliced file (refusing if the printer is mid-print) and optionally start it.
///
/// With `loaded_material` (the resin in the printer), a file sliced for another resin is refused
/// with material_mismatch unless `allow_material_mismatch`. Returns
/// `{"remoteName", "started", "bytes", "material"}`.
pub fn send_file(
    printer: &Value,
    path: &Path,
    start: bool,
    mut progress: Option<Progress>,
    loaded_material: Option<&str>,
    allow_material_mismatch: bool,
) -> Result<Value> {
    if !path.is_file() {
        return Err(EngineError::printer(format!("Sliced file not found: {}", path.display())));
    }
    let file_material = read_file_material(path).unwrap_or_default();
    if let Some(loaded) = loaded_material.filter(|l| !l.is_empty()) {
        if !allow_material_mismatch && materials_match(Some(loaded), Some(&file_material)) == Some(false) {
            return Err(material_mismatch(&file_material, loaded));
        }
    }
    let mut client = connect(printer)?;
    let protocol = client.protocol();
    let allowed = protocol_formats(protocol);
    let suffix = material::suffix_lower(path);
    if !allowed.contains(&suffix.as_str()) {
        let shown = suffix.to_uppercase();
        let shown = shown.trim_start_matches('.');
        let shown = if shown.is_empty() { "extensionless" } else { shown };
        let formats: Vec<String> = allowed.iter().map(|f| f.trim_start_matches('.').to_uppercase()).collect();
        return Err(EngineError::printer(format!(
            "This printer can't print {shown} files; re-slice as {}.",
            formats.join(" or ")
        )));
    }
    let status = client.status()?;
    if matches!(status.state.as_str(), "printing" | "paused" | "busy") {
        return Err(EngineError::printer(format!(
            "Printer is {}; wait for it to finish before uploading.",
            status.detail.to_lowercase()
        )));
    }
    let local_name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let existing = client.list_files()?;
    let name = unique_name(&remote_filename(&local_name, protocol), &existing, protocol)?;
    if let Some(report) = progress.as_mut() {
        report(&format!("Uploading {name}"), 0.0);
    }
    client.upload(path, &name, progress.as_mut().map(|p| &mut **p as &mut dyn FnMut(&str, f64)))?;
    let size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    if protocol == "chitu" {
        // so its progress can name it later: ChiTu boards don't say which file they print
        let starts = if suffix == ".ctb" { read_layer_starts(path) } else { None };
        let _ = sent_files::record(client.ip(), &name, size, starts.as_deref());
    }
    let mut started = false;
    if start {
        if let Some(report) = progress.as_mut() {
            report(&format!("Starting {name}"), 1.0);
        }
        client.start_print(&name)?;
        started = true;
    }
    Ok(json!({ "remoteName": name, "started": started, "bytes": size, "material": file_material }))
}

// --------------------------------------------------------------------------
// Engine routes (engine.py): one connection per printer at a time
// --------------------------------------------------------------------------

fn printer_lock(printer: &Value) -> Arc<Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();
    let key = py_str_or_empty(printer, "ip").trim().to_string();
    let mut locks = LOCKS.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner());
    locks.entry(key).or_default().clone()
}

/// Run `work` holding the printer's lock (a poisoned lock is still a lock).
fn with_printer<T>(printer: &Value, work: impl FnOnce() -> Result<T>) -> Result<T> {
    let lock = printer_lock(printer);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    work()
}

fn require_printer(body: &Value) -> Result<&Value> {
    match body.get("printer") {
        Some(printer @ Value::Object(_)) if !py_str_or_empty(printer, "ip").trim().is_empty() => Ok(printer),
        _ => Err(EngineError::invalid("\"printer\" with an \"ip\" is required.")),
    }
}

/// float(body.get("timeout") or 2.5), with Python's errors for what it can't convert.
fn float_arg(value: Option<&Value>, default: f64) -> Result<f64> {
    let Some(value) = value.filter(|v| truthy(v)) else { return Ok(default) };
    match value {
        Value::Number(n) => Ok(n.as_f64().unwrap_or(default)),
        Value::Bool(b) => Ok(if *b { 1.0 } else { 0.0 }),
        Value::String(s) => {
            let cleaned = s.trim().replace('_', "");
            cleaned
                .parse::<f64>()
                .map_err(|_| EngineError::invalid(format!("could not convert string to float: {}", py_repr(value))))
        }
        Value::Array(_) => Err(EngineError::invalid("float() argument must be a string or a real number, not 'list'")),
        Value::Object(_) => Err(EngineError::invalid("float() argument must be a string or a real number, not 'dict'")),
        Value::Null => Ok(default),
    }
}

/// POST /printers/discover: {"type": "printers", "printers": [...]}.
pub fn discover(body: &Value) -> Result<Value> {
    let items: Vec<Value> = match get_truthy(body, "targets") {
        Some(Value::Array(items)) => items.clone(),
        Some(Value::String(s)) => s.chars().map(|c| Value::String(c.to_string())).collect(),
        Some(Value::Object(map)) => map.keys().map(|k| Value::String(k.clone())).collect(),
        Some(other) => {
            return Err(EngineError::invalid(format!(
                "'{}' object is not iterable",
                match other {
                    Value::Bool(_) => "bool",
                    Value::Number(n) if n.is_f64() => "float",
                    _ => "int",
                }
            )))
        }
        None => Vec::new(),
    };
    let targets: Vec<String> = items.iter().map(|ip| py_str(ip).trim().to_string()).filter(|ip| !ip.is_empty()).collect();
    let timeout = float_arg(body.get("timeout"), 2.5)?;
    let timeout = 10.0f64.min(0.1f64.max(timeout));
    let broadcast = body.get("broadcast").map(truthy).unwrap_or(true);
    let printers = discover_printers(&targets, timeout, broadcast)?;
    Ok(json!({ "type": "printers", "printers": printers.iter().map(PrinterInfo::to_json).collect::<Vec<_>>() }))
}

/// POST /printers/status: {"type": "printer-status", "status": {...}}.
pub fn status(body: &Value) -> Result<Value> {
    let printer = require_printer(body)?;
    with_printer(printer, || {
        let mut client = connect(printer)?;
        Ok(json!({ "type": "printer-status", "status": client.status()?.to_json() }))
    })
}

fn status_one(printer: &Value) -> Value {
    if !printer.is_object() {
        return json!({ "id": null, "ok": false, "error": "not a printer" });
    }
    let id = printer.get("id").cloned().unwrap_or(Value::Null);
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        with_printer(printer, || connect(printer)?.status())
    }));
    match result {
        Ok(Ok(status)) => {
            let mut entry = Map::new();
            entry.insert("id".into(), id);
            entry.insert("ok".into(), Value::Bool(true));
            if let Value::Object(fields) = status.to_json() {
                entry.extend(fields);
            }
            Value::Object(entry)
        }
        Ok(Err(error)) => json!({ "id": id, "ok": false, "error": util::error_text(&error) }),
        Err(_) => json!({ "id": id, "ok": false, "error": "internal error" }),
    }
}

/// POST /printers/status-all: {"type": "printer-statuses", "statuses": [...]}. A printer that
/// fails is reported with ok: false and its error; it never fails the request.
pub fn status_all(body: &Value) -> Result<Value> {
    let Some(Value::Array(printers)) = body.get("printers") else {
        return Err(EngineError::invalid("\"printers\" must be a list."));
    };
    if printers.is_empty() {
        return Ok(json!({ "type": "printer-statuses", "statuses": [] }));
    }
    let workers = printers.len().min(16);
    let next = AtomicUsize::new(0);
    let results: Mutex<Vec<Value>> = Mutex::new(vec![Value::Null; printers.len()]);
    std::thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| loop {
                let index = next.fetch_add(1, Ordering::Relaxed);
                let Some(printer) = printers.get(index) else { break };
                let entry = status_one(printer);
                results.lock().unwrap_or_else(|e| e.into_inner())[index] = entry;
            });
        }
    });
    let statuses = results.into_inner().unwrap_or_else(|e| e.into_inner());
    Ok(json!({ "type": "printer-statuses", "statuses": statuses }))
}

/// POST /printers/control: pause / resume / stop, then {"type": "printer-status", "status": {...}}.
pub fn control(body: &Value) -> Result<Value> {
    let printer = require_printer(body)?;
    let action = py_str_or_empty(body, "action");
    if !matches!(action.as_str(), "pause" | "resume" | "stop") {
        return Err(EngineError::invalid("\"action\" must be pause, resume or stop.").with_details(json!({ "action": action })));
    }
    with_printer(printer, || {
        let mut client = connect(printer)?;
        match action.as_str() {
            "pause" => client.pause()?,
            "resume" => client.resume()?,
            _ => client.stop()?,
        }
        Ok(json!({ "type": "printer-status", "status": client.status()?.to_json() }))
    })
}

fn require_file(body: &Value) -> Result<String> {
    let path = py_str_or_empty(body, "path");
    if path.is_empty() || !Path::new(&path).is_file() {
        return Err(EngineError::invalid("\"path\" must be a sliced file on this PC.").with_details(json!({ "path": path })));
    }
    Ok(path)
}

/// engine.py _check_send: the printer, the file, and the material check before any connection.
fn check_send(body: &Value) -> Result<(&Value, String)> {
    let printer = require_printer(body)?;
    let path = require_file(body)?;
    let loaded = py_str_or_empty(body, "loadedMaterial").trim().to_string();
    if !loaded.is_empty() && !body.get("allowMaterialMismatch").is_some_and(truthy) {
        let file_material = read_file_material(Path::new(&path)).unwrap_or_default();
        if materials_match(Some(&loaded), Some(&file_material)) == Some(false) {
            return Err(material_mismatch(&file_material, &loaded));
        }
    }
    Ok((printer, path))
}

/// POST /files/material: {"type": "file-material", "path": ..., "material": ... | null}.
pub fn file_material(body: &Value) -> Result<Value> {
    let path = require_file(body)?;
    let material = read_file_material(Path::new(&path));
    Ok(json!({ "type": "file-material", "path": path, "material": material }))
}

/// POST /printers/send: progress messages {"type": "progress", "message", "fraction"} through
/// `progress`, then {"type": "printer-sent", "remoteName", "started", "bytes", "material"}.
pub fn send(body: &Value, progress: &mut dyn FnMut(Value)) -> Result<Value> {
    let (printer, path) = check_send(body)?;
    let loaded = py_str_or_empty(body, "loadedMaterial");
    let mut report = |message: &str, fraction: f64| {
        progress(json!({ "type": "progress", "message": message, "fraction": fraction }));
    };
    let result = with_printer(printer, || {
        send_file(
            printer,
            Path::new(&path),
            body.get("start").is_some_and(truthy),
            Some(&mut report),
            Some(loaded.as_str()).filter(|l| !l.is_empty()),
            body.get("allowMaterialMismatch").is_some_and(truthy),
        )
    })?;
    let mut out = Map::new();
    out.insert("type".into(), json!("printer-sent"));
    if let Value::Object(fields) = result {
        out.extend(fields);
    }
    Ok(Value::Object(out))
}
