//! The HTTP engine (Python: resin_slicer/engine.py, docs/ENGINE.md): same routes, sign-in,
//! streaming and error shape, so Hangar and EZSlicer's window talk to it unchanged.

use crate::api;
use crate::error::EngineError;
use serde_json::{json, Value};
use std::io::Read;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tiny_http::{Header, Method, Request, Response, Server};

const NDJSON: &str = "application/x-ndjson";
const MAX_BODY_BYTES: usize = 512 * 1024 * 1024;
const PUBLIC: [&str; 4] = ["/api/health", "/api/version", "/api/capabilities", "/api/openapi.json"];
const KEEPALIVE: Duration = Duration::from_secs(2);

pub const CAPABILITIES: [&str; 16] = [
    "engine.info",
    "profiles.list",
    "supports.preview",
    "slice.run",
    "slice.layer-images",
    "formats.ctb",
    "formats.goo",
    "printers.discover",
    "printers.status",
    "printers.status-all",
    "printers.send",
    "printers.control",
    "printers.material-check",
    "files.material",
    // new in the Rust engine
    "supports.base-under-supports",
    "supports.tapered-posts",
];

pub fn version_json() -> Value {
    json!({
        "app": crate::ENGINE_ID,
        "name": "EZSlicer",
        "version": crate::VERSION,
        "api": crate::API_VERSION,
        "commit": option_env!("EZSLICER_COMMIT").unwrap_or(""),
        "date": option_env!("EZSLICER_DATE").unwrap_or(""),
        "runtime": "rust",
        "python": "",
    })
}

fn header(name: &str, value: &str) -> Header {
    Header::from_bytes(name.as_bytes(), value.as_bytes()).expect("header")
}

fn json_response(status: u16, body: &Value) -> Response<std::io::Cursor<Vec<u8>>> {
    let data = serde_json::to_vec(body).expect("json");
    Response::from_data(data)
        .with_status_code(status)
        .with_header(header("Content-Type", "application/json; charset=utf-8"))
        .with_header(header("Cache-Control", "no-store"))
}

fn error_body(e: &EngineError) -> Value {
    json!({"error": {"code": e.code, "message": e.message, "details": e.details.clone().unwrap_or(json!({}))}})
}

/// A streamed answer: messages from the job, a blank line every 2 s while it's quiet.
struct Stream {
    rx: mpsc::Receiver<Vec<u8>>,
    buf: Vec<u8>,
    pos: usize,
    done: bool,
}

impl Read for Stream {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        if self.pos >= self.buf.len() {
            if self.done {
                return Ok(0);
            }
            match self.rx.recv_timeout(KEEPALIVE) {
                Ok(line) => self.buf = line,
                Err(mpsc::RecvTimeoutError::Timeout) => self.buf = b"\n".to_vec(),
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    self.done = true;
                    return Ok(0);
                }
            }
            self.pos = 0;
        }
        let n = out.len().min(self.buf.len() - self.pos);
        out[..n].copy_from_slice(&self.buf[self.pos..self.pos + n]);
        self.pos += n;
        Ok(n)
    }
}

type Job = Box<dyn FnOnce(&(dyn Fn(Value) + Sync), &AtomicBool) -> Result<Value, EngineError> + Send>;

pub struct Engine {
    token: String,
    started: Instant,
    jobs: AtomicUsize,
}

impl Engine {
    pub fn new(token: String) -> Arc<Self> {
        Arc::new(Self { token, started: Instant::now(), jobs: AtomicUsize::new(0) })
    }

    fn authorized(&self, req: &Request) -> bool {
        req.headers().iter().any(|h| {
            h.field.equiv("Authorization") && {
                let v = h.value.as_str();
                let (scheme, tok) = v.split_once(' ').unwrap_or(("", ""));
                scheme.eq_ignore_ascii_case("bearer") && constant_eq(tok.trim().as_bytes(), self.token.as_bytes())
            }
        })
    }

    pub fn handle(self: &Arc<Self>, mut req: Request) {
        let url = req.url().to_string();
        let (path, query) = url.split_once('?').unwrap_or((&url, ""));
        let path = path.trim_end_matches('/').to_string();
        let path = if path.is_empty() { "/".to_string() } else { path };
        let method = req.method().clone();
        let wants_stream = query.split('&').any(|kv| matches!(kv, "stream=1" | "stream=true" | "stream=yes"))
            || req.headers().iter().any(|h| h.field.equiv("Accept") && h.value.as_str().contains(NDJSON));

        let routes: &[(&str, &str)] = &[
            ("GET", "/api/health"),
            ("GET", "/api/version"),
            ("GET", "/api/capabilities"),
            ("GET", "/api/openapi.json"),
            ("GET", "/api/v1/info"),
            ("GET", "/api/v1/profiles"),
            ("POST", "/api/v1/preview"),
            ("POST", "/api/v1/slice"),
            ("POST", "/api/v1/printers/discover"),
            ("POST", "/api/v1/printers/status"),
            ("POST", "/api/v1/printers/status-all"),
            ("POST", "/api/v1/printers/control"),
            ("POST", "/api/v1/printers/send"),
            ("POST", "/api/v1/files/material"),
        ];
        let m = method.as_str().to_ascii_uppercase();
        if !routes.iter().any(|(rm, rp)| *rm == m && *rp == path) {
            let e = if routes.iter().any(|(_, rp)| *rp == path) {
                EngineError::new("method_not_allowed", format!("{m} isn't allowed on {path}."))
            } else {
                EngineError::new("not_found", format!("There's no {path} here.")).with_details(json!({"path": path}))
            };
            let _ = req.respond(json_response(e.status(), &error_body(&e)));
            return;
        }
        if !PUBLIC.contains(&path.as_str()) && !self.authorized(&req) {
            let e = EngineError::new("unauthorized", "This engine needs the token it was started with (Authorization: Bearer ...).");
            let _ = req.respond(json_response(401, &error_body(&e)));
            return;
        }
        let body: Value = if method == Method::Post {
            let mut raw = Vec::new();
            let len = req.body_length().unwrap_or(0);
            if len > MAX_BODY_BYTES {
                let e = EngineError::new("too_large", "The request is too large.");
                let _ = req.respond(json_response(413, &error_body(&e)));
                return;
            }
            if req.as_reader().read_to_end(&mut raw).is_err() {
                return;
            }
            if raw.iter().all(|b| b.is_ascii_whitespace()) {
                json!({})
            } else {
                match serde_json::from_slice::<Value>(&raw) {
                    Ok(v) if v.is_object() => v,
                    Ok(_) => return self.fail(req, EngineError::new("invalid_json", "The request body must be a JSON object.")),
                    Err(e) => return self.fail(req, EngineError::new("invalid_json", format!("The request body isn't JSON: {e}"))),
                }
            }
        } else {
            json!({})
        };

        let simple = |r: Result<Value, EngineError>| match r {
            Ok(v) => json_response(200, &v),
            Err(e) => json_response(e.status(), &error_body(&e)),
        };
        match path.as_str() {
            "/api/health" => {
                let _ = req.respond(json_response(200, &json!({"ok": true, "uptimeS": (self.started.elapsed().as_secs_f64() * 10.0).round() / 10.0, "jobs": self.jobs.load(Ordering::Relaxed)})));
            }
            "/api/version" => {
                let _ = req.respond(json_response(200, &version_json()));
            }
            "/api/capabilities" => {
                let _ = req.respond(json_response(200, &json!({"api": crate::API_VERSION, "features": CAPABILITIES})));
            }
            "/api/openapi.json" => {
                let doc: Value = serde_json::from_str(include_str!("../openapi.json")).unwrap_or(json!({}));
                let _ = req.respond(json_response(200, &doc));
            }
            "/api/v1/info" => {
                let mut v = version_json();
                v["type"] = json!("info");
                v["engine"] = json!("EZSlicer");
                let _ = req.respond(json_response(200, &v));
            }
            "/api/v1/profiles" => {
                let _ = req.respond(json_response(200, &api::profiles_json()));
            }
            "/api/v1/preview" | "/api/v1/slice" => {
                if body.get("inputPath").is_none() && body.get("models").and_then(|m| m.as_array()).map_or(true, |a| a.is_empty()) {
                    return self.fail(req, EngineError::invalid("\"inputPath\" or \"models\" is required."));
                }
                let is_slice = path.ends_with("slice");
                if is_slice {
                    if body.get("outputPath").and_then(|v| v.as_str()).map_or(true, |s| s.trim().is_empty()) {
                        return self.fail(req, EngineError::invalid("\"outputPath\" is required."));
                    }
                    let fmt = body.get("format").and_then(|v| v.as_str()).unwrap_or("goo").to_ascii_lowercase();
                    if fmt != "ctb" && fmt != "goo" {
                        return self.fail(req, EngineError::invalid("\"format\" must be ctb or goo.").with_details(json!({"format": fmt})));
                    }
                }
                let job: Job = Box::new(move |emit, cancel| {
                    let progress = |m: String| emit(json!({"type": "progress", "message": m}));
                    if is_slice { api::slice(&body, &progress, cancel) } else { api::preview(&body, &progress, cancel) }
                });
                self.run(req, job, wants_stream);
            }
            #[cfg(feature = "printers")]
            "/api/v1/printers/discover" => {
                let _ = req.respond(simple(crate::printers::discover(&body)));
            }
            #[cfg(feature = "printers")]
            "/api/v1/printers/status" => {
                let _ = req.respond(simple(crate::printers::status(&body)));
            }
            #[cfg(feature = "printers")]
            "/api/v1/printers/status-all" => {
                let _ = req.respond(simple(crate::printers::status_all(&body)));
            }
            #[cfg(feature = "printers")]
            "/api/v1/printers/control" => {
                let _ = req.respond(simple(crate::printers::control(&body)));
            }
            #[cfg(feature = "printers")]
            "/api/v1/files/material" => {
                let _ = req.respond(simple(crate::printers::file_material(&body)));
            }
            #[cfg(feature = "printers")]
            "/api/v1/printers/send" => {
                let job: Job = Box::new(move |emit, _cancel| {
                    let mut forward = |m: Value| emit(m);
                    crate::printers::send(&body, &mut forward)
                });
                self.run(req, job, wants_stream);
            }
            _ => {
                let _ = simple(Ok(json!({})));
                let e = EngineError::new("not_found", "This engine was built without printer connections.");
                let _ = req.respond(json_response(404, &error_body(&e)));
            }
        }
    }

    fn fail(&self, req: Request, e: EngineError) {
        let _ = req.respond(json_response(e.status(), &error_body(&e)));
    }

    /// Run a long job: streamed (NDJSON, result last) or just the result.
    fn run(self: &Arc<Self>, req: Request, job: Job, stream: bool) {
        self.jobs.fetch_add(1, Ordering::Relaxed);
        let cancel = Arc::new(AtomicBool::new(false));
        if !stream {
            let result = job(&|_m| {}, &cancel);
            self.jobs.fetch_sub(1, Ordering::Relaxed);
            let resp = match result {
                Ok(v) => json_response(200, &v),
                Err(e) => json_response(e.status(), &error_body(&e)),
            };
            let _ = req.respond(resp);
            return;
        }
        let (tx, rx) = mpsc::channel::<Vec<u8>>();
        let worker_cancel = cancel.clone();
        let me = self.clone();
        std::thread::spawn(move || {
            let tx2 = std::sync::Mutex::new(tx);
            let emit = |m: Value| {
                let mut line = serde_json::to_vec(&m).expect("json");
                line.push(b'\n');
                // the client hung up: stop the job
                if tx2.lock().map(|t| t.send(line).is_err()).unwrap_or(true) {
                    worker_cancel.store(true, Ordering::Relaxed);
                }
            };
            let result = job(&emit, &worker_cancel);
            let last = match result {
                Ok(v) => v,
                Err(e) => json!({"type": "error", "message": e.message, "error": {"code": e.code, "message": e.message, "details": e.details.clone().unwrap_or(json!({}))}}),
            };
            emit(last);
            me.jobs.fetch_sub(1, Ordering::Relaxed);
        });
        let response = Response::new(
            200.into(),
            vec![header("Content-Type", "application/x-ndjson; charset=utf-8"), header("Cache-Control", "no-store")],
            Stream { rx, buf: Vec::new(), pos: 0, done: false },
            None, // unknown length: chunked
            None,
        );
        if req.respond(response).is_err() {
            cancel.store(true, Ordering::Relaxed);
        }
    }
}

fn constant_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Serve until the watched process exits. Prints the startup line on stdout.
pub fn serve(host: &str, port: u16, token: String, parent: Option<u32>) -> std::io::Result<()> {
    let server = Server::http(format!("{host}:{port}")).map_err(|e| std::io::Error::other(e.to_string()))?;
    let port = server.server_addr().to_ip().map(|a| a.port()).unwrap_or(port);
    {
        use std::io::Write;
        let line = json!({"engine": crate::ENGINE_ID, "version": crate::VERSION, "api": crate::API_VERSION, "port": port});
        let mut out = std::io::stdout().lock();
        out.write_all(serde_json::to_string(&line).expect("json").as_bytes())?;
        out.write_all(b"\n")?;
        out.flush()?;
    }
    if let Some(pid) = parent {
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_secs(2));
            if !crate::server::process_alive(pid) {
                std::process::exit(0);
            }
        });
    }
    let engine = Engine::new(token);
    let log = std::env::var("EZSLICER_ENGINE_LOG").map(|v| !v.is_empty() && v != "0").unwrap_or(false);
    for req in server.incoming_requests() {
        if log {
            eprintln!("ezslicer-engine: {} {}", req.method(), req.url());
        }
        let e = engine.clone();
        std::thread::spawn(move || e.handle(req));
    }
    Ok(())
}

#[cfg(windows)]
mod win {
    #[repr(C)]
    #[allow(non_snake_case)]
    pub struct PROCESSENTRY32W {
        pub dwSize: u32,
        pub cntUsage: u32,
        pub th32ProcessID: u32,
        pub th32DefaultHeapID: usize,
        pub th32ModuleID: u32,
        pub cntThreads: u32,
        pub th32ParentProcessID: u32,
        pub pcPriClassBase: i32,
        pub dwFlags: u32,
        pub szExeFile: [u16; 260],
    }
    extern "system" {
        pub fn OpenProcess(access: u32, inherit: i32, pid: u32) -> isize;
        pub fn GetExitCodeProcess(h: isize, code: *mut u32) -> i32;
        pub fn CloseHandle(h: isize) -> i32;
        pub fn CreateToolhelp32Snapshot(flags: u32, pid: u32) -> isize;
        pub fn Process32FirstW(snap: isize, entry: *mut PROCESSENTRY32W) -> i32;
        pub fn Process32NextW(snap: isize, entry: *mut PROCESSENTRY32W) -> i32;
        pub fn GetCurrentProcessId() -> u32;
    }
}

/// Is process `pid` still running?
pub fn process_alive(pid: u32) -> bool {
    #[cfg(windows)]
    unsafe {
        const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
        const STILL_ACTIVE: u32 = 259;
        let h = win::OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h == 0 {
            return false;
        }
        let mut code = 0u32;
        let ok = win::GetExitCodeProcess(h, &mut code) != 0;
        win::CloseHandle(h);
        ok && code == STILL_ACTIVE
    }
    #[cfg(not(windows))]
    {
        std::path::Path::new(&format!("/proc/{pid}")).exists()
    }
}

/// The process that started this one.
pub fn parent_pid() -> Option<u32> {
    #[cfg(windows)]
    unsafe {
        const TH32CS_SNAPPROCESS: u32 = 0x2;
        let me = win::GetCurrentProcessId();
        let snap = win::CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snap == -1 || snap == 0 {
            return None;
        }
        let mut e: win::PROCESSENTRY32W = std::mem::zeroed();
        e.dwSize = std::mem::size_of::<win::PROCESSENTRY32W>() as u32;
        let mut found = None;
        if win::Process32FirstW(snap, &mut e) != 0 {
            loop {
                if e.th32ProcessID == me {
                    found = Some(e.th32ParentProcessID);
                    break;
                }
                if win::Process32NextW(snap, &mut e) == 0 {
                    break;
                }
            }
        }
        win::CloseHandle(snap);
        found
    }
    #[cfg(not(windows))]
    {
        std::fs::read_to_string("/proc/self/stat").ok().and_then(|s| s.rsplit(')').next()?.split_whitespace().nth(1)?.parse().ok())
    }
}
