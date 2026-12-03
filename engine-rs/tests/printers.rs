//! Printer connections (src/printers): the substance of tests/test_network_printers.py,
//! test_material_tags.py and test_engine.py's EngineSendTests, against a fake ChiTu board (UDP)
//! and a fake SDCP printer (WebSocket + HTTP upload) on 127.0.0.1.

use ezslicer::printers::{self, sent_files, ChituPrinter, WebSocket};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream, UdpSocket};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::JoinHandle;
use std::time::Duration;

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests").join("fixtures").join("printers").join(name)
}

// The ports and EZSLICER_DATA_DIR are process-wide: one test at a time.
static SERIAL: Mutex<()> = Mutex::new(());

struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        static COUNT: AtomicUsize = AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!(
            "ezslicer-printers-{}-{}",
            std::process::id(),
            COUNT.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).unwrap();
        TempDir(path)
    }
    fn join(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// The serial lock plus a data folder of its own (never this PC's real list of sent files).
struct Env {
    _guard: MutexGuard<'static, ()>,
    _data: TempDir,
}

fn env() -> Env {
    let guard = SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let data = TempDir::new();
    std::env::set_var("EZSLICER_DATA_DIR", &data.0);
    printers::set_ports_for_tests(3000, 3000, 3030);
    Env { _guard: guard, _data: data }
}

// --------------------------------------------------------------------------
// Fake ChiTu board
// --------------------------------------------------------------------------

#[derive(Default)]
struct BoardState {
    files: BTreeMap<String, Vec<u8>>,
    printing: bool,
    resend_once_at: Option<u32>,
    writing: Option<String>,
    buffer: Vec<u8>,
    bad_frames: usize,
    commands: Vec<String>,
    /// (byte, file size) M4000 reports while printing; else 250/1000
    reading: Option<(u64, u64)>,
    /// hold the lines after an "Error" line back until just before the next answer
    late_ok: bool,
    held: Vec<String>,
}

struct FakeChituBoard {
    state: Arc<Mutex<BoardState>>,
    running: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl FakeChituBoard {
    fn start(files: &[(&str, &[u8])]) -> Self {
        let sock = UdpSocket::bind("127.0.0.1:0").unwrap();
        sock.set_read_timeout(Some(Duration::from_millis(200))).unwrap();
        let port = sock.local_addr().unwrap().port();
        let mut state = BoardState::default();
        for (name, data) in files {
            state.files.insert(name.to_string(), data.to_vec());
        }
        let state = Arc::new(Mutex::new(state));
        let running = Arc::new(AtomicBool::new(true));
        let thread = {
            let (state, running) = (state.clone(), running.clone());
            std::thread::spawn(move || board_loop(sock, state, running))
        };
        printers::set_ports_for_tests(port, port, 3030);
        FakeChituBoard { state, running, thread: Some(thread) }
    }
    fn state(&self) -> MutexGuard<'_, BoardState> {
        self.state.lock().unwrap()
    }
}

impl Drop for FakeChituBoard {
    fn drop(&mut self) {
        self.running.store(false, Ordering::Relaxed);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn board_reply(sock: &UdpSocket, state: &mut BoardState, addr: SocketAddr, lines: &[String]) {
    let send = |line: &str| {
        let _ = sock.send_to(line.as_bytes(), addr);
    };
    if !state.late_ok {
        lines.iter().for_each(|l| send(l));
        return;
    }
    for line in state.held.drain(..) {
        send(&line);
    }
    if lines.first().is_some_and(|l| l.starts_with("Error")) {
        send(&lines[0]);
        state.held.extend(lines[1..].iter().cloned());
    } else {
        lines.iter().for_each(|l| send(l));
    }
}

fn board_loop(sock: UdpSocket, state: Arc<Mutex<BoardState>>, running: Arc<AtomicBool>) {
    let mut buffer = vec![0u8; 65535];
    while running.load(Ordering::Relaxed) {
        let (count, addr) = match sock.recv_from(&mut buffer) {
            Ok(got) => got,
            // Windows reports an earlier reply to a client that had already closed as a reset
            // on the next read; a real board just carries on.
            Err(e) if matches!(e.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock | std::io::ErrorKind::ConnectionReset) => continue,
            Err(_) => return,
        };
        let data = &buffer[..count];
        let mut s = state.lock().unwrap();
        let reply = |s: &mut BoardState, lines: &[&str]| {
            let lines: Vec<String> = lines.iter().map(|l| l.to_string()).collect();
            board_reply(&sock, s, addr, &lines);
        };
        if s.writing.is_some() && data != b"M29" && data.last() == Some(&0x83) && data.len() >= 6 {
            let body = &data[..data.len() - 2];
            let check = data[data.len() - 2];
            let expected = body.iter().fold(0u8, |a, b| a ^ b);
            let offset = u32::from_le_bytes(body[body.len() - 4..].try_into().unwrap());
            if check != expected {
                s.bad_frames += 1;
                reply(&mut s, &[&format!("resend {offset}")]);
                continue;
            }
            if s.resend_once_at == Some(offset) {
                s.resend_once_at = None;
                reply(&mut s, &[&format!("resend {offset}")]);
                continue;
            }
            let chunk = &body[..body.len() - 4];
            let end = offset as usize + chunk.len();
            if s.buffer.len() < end {
                s.buffer.resize(end, 0);
            }
            s.buffer[offset as usize..end].copy_from_slice(chunk);
            reply(&mut s, &["ok"]);
            continue;
        }
        let text = String::from_utf8_lossy(data).into_owned();
        s.commands.push(text.clone());
        if text == "M99999" {
            reply(&mut s, &["ok MAC:00:e0:4c:25:00:34 IP:127.0.0.1 VER:V1.4.1 ID:34,00,25 NAME:CBD\r\n"]);
        } else if text == "M4000" {
            let (position, total) = if s.printing { s.reading.unwrap_or((250, 1000)) } else { (0, 0) };
            reply(&mut s, &[&format!("ok B:0/0 X:0.000 Y:0.000 Z:0.000 F:256/256 D:{position}/{total}/0")]);
        } else if text == "M27" {
            if s.printing {
                reply(&mut s, &["SD printing byte 250/1000", "ok N:0"]);
            } else {
                reply(&mut s, &["Error:It's not printing now!", "ok N:0"]);
            }
        } else if text == "M20" {
            let mut lines = vec!["Begin file list".to_string()];
            lines.extend(s.files.keys().map(|name| format!("{name} 536976908")));
            lines.push("End file list".into());
            lines.push(format!("ok L:{}", s.files.len()));
            let refs: Vec<&str> = lines.iter().map(String::as_str).collect();
            reply(&mut s, &refs);
        } else if let Some(name) = text.strip_prefix("M28 ") {
            s.writing = Some(name.to_string());
            s.buffer.clear();
            reply(&mut s, &["ok N:0"]);
        } else if text == "M29" {
            if let Some(name) = s.writing.take() {
                let data = std::mem::take(&mut s.buffer);
                s.files.insert(name.clone(), data);
                reply(&mut s, &[&format!("Done saving file!\r\n// {name}"), "ok N:0"]);
            } else {
                reply(&mut s, &["ok N:0"]);
            }
        } else if let Some(name) = text.strip_prefix("M30 ") {
            s.files.remove(name);
            reply(&mut s, &[&format!("File deleted :{name}"), "ok N:0"]);
        } else if text.starts_with("M6030 ") {
            s.printing = true;
            reply(&mut s, &["ok N:0"]);
        } else {
            reply(&mut s, &["ok N:0"]);
        }
    }
}

fn chitu() -> Value {
    json!({"ip": "127.0.0.1", "protocol": "chitu"})
}

// --------------------------------------------------------------------------
// ChiTu
// --------------------------------------------------------------------------

#[test]
fn frame_layout() {
    let frame = printers::chitu_frame(b"\x01\x02", 0x01020304);
    assert_eq!(&frame[..2], b"\x01\x02");
    assert_eq!(&frame[2..6], b"\x04\x03\x02\x01"); // little-endian offset
    let expected = frame[..6].iter().fold(0u8, |a, b| a ^ b);
    assert_eq!(frame[6], expected);
    assert_eq!(frame[7], 0x83);
}

#[test]
fn upload_reassembles_file_with_resend() {
    let _env = env();
    let board = FakeChituBoard::start(&[("existing.ctb", b"")]);
    let payload: Vec<u8> = (0..5000u32).map(|i| ((i * 31 + 7) % 256) as u8).collect();
    board.state().resend_once_at = Some(1280);
    let tmp = TempDir::new();
    let path = tmp.join("part.ctb");
    std::fs::write(&path, &payload).unwrap();
    let mut seen = Vec::new();
    {
        let printer = ChituPrinter::new("127.0.0.1", 1.0).unwrap();
        let mut report = |_: &str, fraction: f64| seen.push(fraction);
        printer.upload(&path, "part.ctb", Some(&mut report)).unwrap();
    }
    let state = board.state();
    assert_eq!(state.files["part.ctb"], payload);
    assert_eq!(state.bad_frames, 0);
    assert_eq!(*seen.last().unwrap(), 1.0);
    assert!(state.resend_once_at.is_none(), "the board asked for a resend");
}

#[test]
fn status_and_files() {
    let _env = env();
    let board = FakeChituBoard::start(&[("existing.ctb", b"")]);
    {
        let printer = ChituPrinter::new("127.0.0.1", 1.0).unwrap();
        assert_eq!(printer.status().unwrap().state, "idle");
        assert_eq!(printer.list_files().unwrap(), vec!["existing.ctb".to_string()]);
    }
    board.state().printing = true;
    let printer = ChituPrinter::new("127.0.0.1", 1.0).unwrap();
    let status = printer.status().unwrap();
    assert_eq!(status.state, "printing");
    assert!((status.progress.unwrap() - 0.25).abs() < 1e-9);
    assert_eq!(status.detail, "Printing 25%");
    assert_eq!(status.raw["m4000"], json!("ok B:0/0 X:0.000 Y:0.000 Z:0.000 F:256/256 D:250/1000/0"));
}

#[test]
fn late_ok_after_error_is_not_the_next_answer() {
    // The board's "ok" after "Error:It's not printing now!" can arrive late; it must not be read
    // as the file list's answer (an empty list lets a send overwrite a file). Worst case: the
    // held-back "ok" lands just after the client clears its socket, right before the next answer.
    let _env = env();
    let board = FakeChituBoard::start(&[("existing.ctb", b"")]);
    board.state().late_ok = true;
    for _ in 0..5 {
        let printer = ChituPrinter::new("127.0.0.1", 1.0).unwrap();
        assert_eq!(printer.status().unwrap().state, "idle");
        assert_eq!(printer.list_files().unwrap(), vec!["existing.ctb".to_string()]);
    }
}

#[test]
fn send_file_picks_unused_name_and_starts() {
    let _env = env();
    let board = FakeChituBoard::start(&[("existing.ctb", b"")]);
    let tmp = TempDir::new();
    let path = tmp.join("existing.ctb");
    std::fs::write(&path, vec![b'x'; 300]).unwrap();
    let result = printers::send_file(&chitu(), &path, true, None, None, false).unwrap();
    assert_eq!(result["remoteName"], json!("existing-2.ctb"));
    assert_eq!(result["started"], json!(true));
    assert_eq!(result["bytes"], json!(300));
    assert_eq!(result["material"], json!(""));
    let state = board.state();
    assert_eq!(state.files["existing.ctb"], b""); // original untouched
    assert_eq!(state.files["existing-2.ctb"], vec![b'x'; 300]);
    assert!(state.commands.contains(&"M6030 ':existing-2.ctb'".to_string()));
}

#[test]
fn send_file_refuses_goo_on_chitu() {
    let _env = env();
    let board = FakeChituBoard::start(&[]);
    let tmp = TempDir::new();
    let path = tmp.join("part.goo");
    std::fs::write(&path, b"x").unwrap();
    let error = printers::send_file(&chitu(), &path, false, None, None, false).unwrap_err();
    assert_eq!(error.code, "printer_error");
    assert_eq!(error.message, "This printer can't print GOO files; re-slice as CTB.");
    assert!(!board.state().commands.iter().any(|c| c.starts_with("M28")));
}

#[test]
fn send_file_refuses_while_printing() {
    let _env = env();
    let board = FakeChituBoard::start(&[]);
    board.state().printing = true;
    let tmp = TempDir::new();
    let path = tmp.join("new.ctb");
    std::fs::write(&path, b"x").unwrap();
    let error = printers::send_file(&chitu(), &path, false, None, None, false).unwrap_err();
    assert_eq!(error.code, "printer_error");
    assert_eq!(error.message, "Printer is printing 25%; wait for it to finish before uploading.");
    assert!(!board.state().commands.iter().any(|c| c.starts_with("M28")));
}

#[test]
fn a_print_this_pc_sent_is_named_with_its_layer() {
    let _env = env();
    let board = FakeChituBoard::start(&[]);
    let tmp = TempDir::new();
    let path = tmp.join("bracket.ctb");
    std::fs::copy(fixture("cube.ctb"), &path).unwrap();
    let starts = printers::read_layer_starts(&path).unwrap();
    assert_eq!(starts.len(), 6);
    let size = std::fs::metadata(&path).unwrap().len();
    printers::send_file(&chitu(), &path, true, None, None, false).unwrap();
    assert_eq!(board.state().files["bracket.ctb"].len() as u64, size);
    // partway through layer 4 of 6
    board.state().reading = Some((starts[3] + 10, size));
    let status = ChituPrinter::new("127.0.0.1", 1.0).unwrap().status().unwrap();
    assert_eq!(
        (status.state.as_str(), status.filename.as_str(), status.current_layer.clone(), status.total_layers.clone()),
        ("printing", "bracket.ctb", Some(json!(4)), Some(json!(6)))
    );
    assert!((status.progress.unwrap() - 4.0 / 6.0).abs() < 1e-9);
    assert_eq!(status.detail, "Printing - layer 4/6");
    assert_eq!(status.raw["sentFile"]["name"], json!("bracket.ctb"));
    // a file of another size (started from a USB stick, say): still nameless
    board.state().reading = Some((100, size + 1));
    let status = ChituPrinter::new("127.0.0.1", 1.0).unwrap().status().unwrap();
    assert_eq!((status.filename.as_str(), status.current_layer.clone()), ("", None));
    assert!((status.progress.unwrap() - 100.0 / (size + 1) as f64).abs() < 1e-9);
}

#[test]
fn unreachable_chitu_printer_fails_cleanly() {
    let _env = env();
    // nothing listens here: Windows answers with a UDP reset, elsewhere it times out
    printers::set_ports_for_tests(1, 1, 3030);
    let printer = ChituPrinter::new("127.0.0.1", 0.5).unwrap();
    let error = printer.status().unwrap_err();
    assert!(error.code == "unreachable" || error.code == "printer_error", "{error:?}");
    if error.code == "printer_error" {
        assert_eq!(error.message, "127.0.0.1 did not answer M4000");
    } else {
        assert_eq!(error.message, "Nothing answered at that address.");
        assert!(error.details.unwrap()["reason"].as_str().unwrap().contains("10054"));
    }
}

#[test]
fn discovery_finds_the_board() {
    let _env = env();
    let _board = FakeChituBoard::start(&[]);
    let found = printers::discover(&json!({"targets": ["127.0.0.1", ""], "broadcast": false, "timeout": 0.3})).unwrap();
    assert_eq!(found["type"], json!("printers"));
    assert_eq!(
        found["printers"],
        json!([{"ip": "127.0.0.1", "protocol": "chitu", "name": "CBD", "model": "", "firmware": "V1.4.1",
                "mainboard_id": "34,00,25", "mac": "00:e0:4c:25:00:34"}])
    );
    let probed = printers::probe("127.0.0.1", 0.3).unwrap();
    assert_eq!(probed.protocol, "chitu");
    let error = printers::discover(&json!({"timeout": "soon", "broadcast": false})).unwrap_err();
    assert_eq!((error.code, error.message.as_str()), ("invalid_request", "could not convert string to float: 'soon'"));
}

// --------------------------------------------------------------------------
// sent files
// --------------------------------------------------------------------------

#[test]
fn sent_files_newest_first_one_per_size_and_a_few_per_printer() {
    let _env = env();
    for k in 0..(sent_files::KEEP_PER_PRINTER as u64 + 3) {
        sent_files::record("10.0.0.5", &format!("part{k}.ctb"), 1000 + k, Some(&[10, 20, 30])).unwrap();
    }
    sent_files::record("10.0.0.5", "again.ctb", 1005, Some(&[10, 20])).unwrap(); // the same size as part5: replaces it
    assert_eq!(sent_files::lookup("10.0.0.5", 1005).unwrap()["name"], json!("again.ctb"));
    assert!(sent_files::lookup("10.0.0.5", 1000).is_none()); // dropped, the oldest
    assert!(sent_files::lookup("10.0.0.6", 1010).is_none()); // another printer
    assert!(sent_files::lookup("10.0.0.5", 0).is_none());
    let entry = sent_files::lookup("10.0.0.5", 1010).unwrap();
    let layers: Vec<Option<u64>> = [0, 10, 19, 20, 35, 10_000].iter().map(|b| sent_files::layer_at(&entry, *b)).collect();
    assert_eq!(layers, [1, 1, 1, 2, 3, 3].map(Some).to_vec());
    assert!(sent_files::layer_at(&json!({"starts": []}), 50).is_none());
    let sent_at = entry["sentAt"].as_str().unwrap();
    assert_eq!(sent_at.len(), 19);
    assert_eq!(&sent_at[10..11], "T");
}

#[test]
fn only_ezslicer_ctb_files_have_a_layer_table_to_read() {
    let tmp = TempDir::new();
    let other = tmp.join("other.ctb");
    let mut bytes = b"\x07\x01\xfd\x12".to_vec();
    bytes.extend(vec![0u8; 5000]);
    std::fs::write(&other, bytes).unwrap();
    assert!(printers::read_layer_starts(&other).is_none());
    assert!(printers::read_layer_starts(&tmp.join("missing.ctb")).is_none());
    assert_eq!(printers::read_layer_starts(&fixture("cube.ctb")).unwrap(), vec![6251, 6402, 6553, 6704, 6855, 7006]);
}

// --------------------------------------------------------------------------
// helpers
// --------------------------------------------------------------------------

#[test]
fn parse_chitu_discovery() {
    let info = printers::parse_discovery_reply(
        b"ok MAC:00:e0:4c:25:00:34 IP:10.0.0.5 VER:V1.4.1 ID:34,00,25 NAME:CBD\r\n",
        "10.0.0.5",
    )
    .unwrap();
    assert_eq!((info.protocol.as_str(), info.ip.as_str(), info.firmware.as_str(), info.name.as_str()), ("chitu", "10.0.0.5", "V1.4.1", "CBD"));
    assert_eq!(info.mac, "00:e0:4c:25:00:34");
    let no_ip = printers::parse_discovery_reply(b"ok MAC:aa VER:1", "10.9.9.9").unwrap();
    assert_eq!(no_ip.ip, "10.9.9.9");
}

#[test]
fn parse_sdcp_discovery() {
    let info = printers::parse_discovery_reply(
        br#"{"Id":"x","Data":{"Name":"Mars 5 Ultra","MachineName":"Mars 5 Ultra","MainboardIP":"10.0.0.9","MainboardID":"16ba","ProtocolVersion":"V3.0.0","FirmwareVersion":"V1.5.0"}}"#,
        "10.0.0.9",
    )
    .unwrap();
    assert_eq!((info.protocol.as_str(), info.model.as_str(), info.mainboard_id.as_str()), ("sdcp", "Mars 5 Ultra", "16ba"));
    assert_eq!((info.ip.as_str(), info.firmware.as_str()), ("10.0.0.9", "V1.5.0"));
    assert!(printers::parse_discovery_reply(b"garbage", "1.2.3.4").is_none());
    assert!(printers::parse_discovery_reply(b"{not json", "1.2.3.4").is_none());
    assert!(printers::parse_discovery_reply(br#"{"Data":{"Name":"x"}}"#, "1.2.3.4").is_none());
    assert!(printers::parse_discovery_reply(b"\xff\xfe{", "1.2.3.4").is_none());
}

#[test]
fn remote_filename_cases() {
    assert_eq!(printers::remote_filename("C:/jobs/Imaging_Well_V2_-_Power_Cover_V2.ctb", "chitu"), "Imaging_Well_V2_-_Power_C.ctb");
    assert_eq!(printers::remote_filename("Agar 108\u{3bc}m.GOO", "sdcp"), "Agar 108_m.goo");
    assert_eq!(printers::remote_filename("///.ctb", "chitu"), "print.ctb");
    assert_eq!(printers::remote_filename("C:\\jobs\\plate.ctb", "chitu"), "plate.ctb");
    assert_eq!(printers::remote_filename("..ctb", "sdcp"), "ctb"); // as Python: no extension, dots stripped
    assert_eq!(printers::remote_filename("a.b.goo", "sdcp"), "a.b.goo");
    assert_eq!(printers::remote_filename("", "sdcp"), "print");
}

#[test]
fn unique_name_keeps_chitu_limit() {
    let name = format!("{}.ctb", "a".repeat(25));
    let result = printers::unique_name(&name, &[name.clone()], "chitu").unwrap();
    assert_eq!(result, format!("{}-2.ctb", "a".repeat(23)));
    assert_eq!(printers::unique_name("x.goo", &["X.GOO".into(), "x-2.goo".into()], "sdcp").unwrap(), "x-3.goo");
    assert_eq!(printers::unique_name("new.ctb", &["x.ctb".into()], "chitu").unwrap(), "new.ctb");
}

#[test]
fn sdcp_status_mapping() {
    let idle = printers::sdcp_status_from_json(&json!({"CurrentStatus": [0], "PrintInfo": {"Status": 0}}));
    assert_eq!((idle.state.as_str(), idle.detail.as_str()), ("idle", "Idle"));
    let printing = printers::sdcp_status_from_json(
        &json!({"CurrentStatus": [1], "PrintInfo": {"Status": 3, "CurrentLayer": 50, "TotalLayer": 200, "Filename": "a.goo"}}),
    );
    assert_eq!((printing.state.as_str(), printing.progress, printing.filename.as_str()), ("printing", Some(0.25), "a.goo"));
    assert_eq!(printing.detail, "Exposing - layer 50/200");
    assert_eq!((printing.current_layer.clone(), printing.total_layers.clone()), (Some(json!(50)), Some(json!(200))));
    let paused = printers::sdcp_status_from_json(&json!({"CurrentStatus": [1], "PrintInfo": {"Status": 6, "CurrentLayer": 1, "TotalLayer": 2}}));
    assert_eq!((paused.state.as_str(), paused.detail.as_str()), ("paused", "Paused - layer 1/2"));
    let busy = printers::sdcp_status_from_json(&json!({"CurrentStatus": 2}));
    assert_eq!((busy.state.as_str(), busy.detail.as_str()), ("busy", "Busy (file transfer or self-test)"));
    let unknown = printers::sdcp_status_from_json(&json!({}));
    assert_eq!((unknown.state.as_str(), unknown.detail.as_str()), ("unknown", "No status reported"));
    assert_eq!(unknown.to_json()["raw"], json!({}));
    let odd = printers::sdcp_status_from_json(&json!({"CurrentStatus": [1], "PrintInfo": {"Status": 99, "CurrentLayer": null, "TotalLayer": 5}}));
    assert_eq!((odd.detail.as_str(), odd.progress), ("Printing - layer None/5", None));
    assert_eq!(
        printing.to_json(),
        json!({"state": "printing", "detail": "Exposing - layer 50/200", "progress": 0.25, "current_layer": 50,
               "total_layers": 200, "filename": "a.goo",
               "raw": {"status": {"CurrentStatus": [1], "PrintInfo": {"Status": 3, "CurrentLayer": 50, "TotalLayer": 200, "Filename": "a.goo"}}}})
    );
}

#[test]
fn sdcp_wait_detects_rejected_upload() {
    let mut listings = vec![vec!["u1_part.goo".to_string()], vec!["u1_part.goo".to_string()], vec![]].into_iter();
    let mut list = || Ok(listings.next().unwrap_or_default());
    let error = printers::wait_for_saved_file(&mut list, &mut |_| {}, "u1", "part.goo", None, 5.0).unwrap_err();
    assert_eq!(error.code, "printer_error");
    assert!(error.message.starts_with("The printer did not keep part.goo."));
}

#[test]
fn sdcp_wait_accepts_renamed_file() {
    let mut listings = vec![vec!["u1_part.goo".to_string()], vec!["part.goo".to_string()]].into_iter();
    let mut list = || Ok(listings.next().unwrap_or_else(|| vec!["part.goo".to_string()]));
    let mut checking = Vec::new();
    let mut report = |message: &str, fraction: f64| checking.push((message.to_string(), fraction));
    printers::wait_for_saved_file(&mut list, &mut |_| {}, "u1", "part.goo", Some(&mut report), 5.0).unwrap();
    assert_eq!(checking, vec![("Printer is checking part.goo".to_string(), 1.0)]);
}

#[test]
fn websocket_frames_round_trip() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let left = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
    let (mut right, _) = listener.accept().unwrap();
    let mut ws = WebSocket::from_stream(left);
    let text = "hello ".repeat(30);
    ws.send_text(&text).unwrap(); // >125 bytes uses the 16-bit length form
    let mut raw = vec![0u8; 4 + 4 + text.len()];
    right.read_exact(&mut raw).unwrap();
    assert_eq!(raw[0], 0x81);
    assert_eq!(raw[1], 0x80 | 126);
    let length = u16::from_be_bytes([raw[2], raw[3]]) as usize;
    let (mask, body) = (&raw[4..8], &raw[8..8 + length]);
    let decoded: Vec<u8> = body.iter().enumerate().map(|(i, b)| b ^ mask[i % 4]).collect();
    assert_eq!(String::from_utf8(decoded).unwrap(), text);
    right.write_all(b"\x81\x05howdy").unwrap(); // unmasked server frame
    assert_eq!(ws.recv_text(1.0).unwrap().as_deref(), Some("howdy"));
    // a ping is answered with a pong, then the fragmented message arrives whole
    right.write_all(b"\x89\x02hi\x01\x03abc\x80\x03def").unwrap();
    assert_eq!(ws.recv_text(1.0).unwrap().as_deref(), Some("abcdef"));
    let mut pong = [0u8; 8];
    right.read_exact(&mut pong).unwrap();
    assert_eq!(pong[0], 0x8A);
    assert_eq!(ws.recv_text(0.1).unwrap(), None); // nothing more: None, not an error
    right.write_all(b"\x88\x00").unwrap();
    assert_eq!(ws.recv_text(1.0).unwrap_err().message, "Printer closed the connection");
}

#[test]
fn multipart_body() {
    let (body, content_type) = printers::multipart(&[("Offset", "0".to_string())], "File", "a.goo", b"\x00\x01");
    let boundary = content_type.split("boundary=").nth(1).unwrap().to_string();
    let contains = |needle: &[u8]| body.windows(needle.len()).any(|w| w == needle);
    assert!(contains(format!("--{boundary}").as_bytes()));
    assert!(contains(b"name=\"Offset\"\r\n\r\n0\r\n"));
    assert!(contains(b"filename=\"a.goo\""));
    assert!(body.ends_with(format!("\r\n--{boundary}--\r\n").as_bytes()));
}

// --------------------------------------------------------------------------
// materials
// --------------------------------------------------------------------------

#[test]
fn reads_resin_name_back() {
    assert_eq!(printers::read_file_material(&fixture("cube.goo")).as_deref(), Some("Siraya Fast Grey"));
    assert_eq!(printers::read_file_material(&fixture("cube.ctb")).as_deref(), Some("Siraya Fast Grey"));
}

#[test]
fn long_name_cut_by_goo_still_matches() {
    let long_name = "Resione K+ Tough Grey - Elegoo Mars 5 Ultra 9K";
    let stored = printers::read_file_material(&fixture("long.goo")).unwrap();
    assert_eq!(stored, &long_name[..32]);
    assert_eq!(printers::materials_match(Some(long_name), Some(&stored)), Some(true));
    assert_eq!(printers::read_file_material(&fixture("long.ctb")).as_deref(), Some(long_name));
}

#[test]
fn unknown_file_is_none() {
    let tmp = TempDir::new();
    let path = tmp.join("x.ctb");
    std::fs::write(&path, [0u8; 64]).unwrap();
    assert!(printers::read_file_material(&path).is_none());
    assert!(printers::read_file_material(&tmp.join("missing.goo")).is_none());
    // a GOO header found by its magic, whatever the name
    let renamed = tmp.join("cube.bin");
    std::fs::copy(fixture("cube.goo"), &renamed).unwrap();
    assert_eq!(printers::read_file_material(&renamed).as_deref(), Some("Siraya Fast Grey"));
}

#[test]
fn match_rules() {
    assert_eq!(printers::materials_match(Some("Siraya Fast  grey"), Some("siraya fast-Grey")), Some(true));
    assert_eq!(printers::materials_match(Some("Siraya Fast Grey"), Some("Elegoo ABS-like Clear")), Some(false));
    assert_eq!(printers::materials_match(Some(""), Some("Elegoo ABS-like Clear")), None);
    assert_eq!(printers::materials_match(Some("Standard"), None), None);
    assert_eq!(printers::normalize_material(Some("  K+ Tough, Grey! ")), "k+ tough grey");
}

// --------------------------------------------------------------------------
// engine routes
// --------------------------------------------------------------------------

#[test]
fn send_streams_progress_then_result() {
    let _env = env();
    let board = FakeChituBoard::start(&[]);
    let payload: Vec<u8> = (0..20).flat_map(|_| 0..=255u8).collect();
    let tmp = TempDir::new();
    let path = tmp.join("plate.ctb");
    std::fs::write(&path, &payload).unwrap();
    let mut messages = Vec::new();
    let body = json!({"printer": chitu(), "path": path.to_string_lossy(), "start": true});
    let result = printers::send(&body, &mut |m| messages.push(m)).unwrap();
    assert_eq!(result["type"], json!("printer-sent"));
    assert_eq!(result["remoteName"], json!("plate.ctb"));
    assert_eq!(result["started"], json!(true));
    assert!(messages.iter().all(|m| m["type"] == json!("progress") && m["fraction"].is_number() && m["message"].is_string()));
    assert_eq!(messages.first().unwrap()["message"], json!("Uploading plate.ctb"));
    assert_eq!(messages.last().unwrap(), &json!({"type": "progress", "message": "Starting plate.ctb", "fraction": 1.0}));
    assert_eq!(board.state().files["plate.ctb"], payload);
}

#[test]
fn status_through_engine() {
    let _env = env();
    let _board = FakeChituBoard::start(&[]);
    let body = printers::status(&json!({"printer": chitu()})).unwrap();
    assert_eq!(body["type"], json!("printer-status"));
    assert_eq!(body["status"]["state"], json!("idle"));
    assert_eq!(body["status"]["detail"], json!("Idle"));
    assert_eq!(body["status"]["progress"], Value::Null);
    let error = printers::status(&json!({"printer": {"protocol": "chitu"}})).unwrap_err();
    assert_eq!((error.code, error.message.as_str()), ("invalid_request", "\"printer\" with an \"ip\" is required."));
    assert_eq!(error.status(), 400);
}

#[test]
fn send_refuses_wrong_format() {
    let _env = env();
    let _board = FakeChituBoard::start(&[]);
    let tmp = TempDir::new();
    let path = tmp.join("plate.goo");
    std::fs::write(&path, b"x").unwrap();
    let error = printers::send(&json!({"printer": chitu(), "path": path.to_string_lossy()}), &mut |_| {}).unwrap_err();
    assert_eq!(error.status(), 502);
    assert_eq!(error.code, "printer_error");
    assert_eq!(error.message, "This printer can't print GOO files; re-slice as CTB.");
}

#[test]
fn send_checks_path_and_material_first() {
    let _env = env();
    let board = FakeChituBoard::start(&[]);
    let error = printers::send(&json!({"printer": chitu(), "path": "C:/no/such/file.ctb"}), &mut |_| {}).unwrap_err();
    assert_eq!((error.code, error.message.as_str()), ("invalid_request", "\"path\" must be a sliced file on this PC."));
    assert_eq!(error.details.unwrap(), json!({"path": "C:/no/such/file.ctb"}));
    let tmp = TempDir::new();
    let path = tmp.join("cube.ctb");
    std::fs::copy(fixture("cube.ctb"), &path).unwrap();
    let body = json!({"printer": chitu(), "path": path.to_string_lossy(), "loadedMaterial": " Elegoo ABS-like Clear "});
    let error = printers::send(&body, &mut |_| {}).unwrap_err();
    assert_eq!(error.code, "material_mismatch");
    assert_eq!(error.status(), 409);
    assert_eq!(
        error.message,
        "This file was sliced for Siraya Fast Grey, but Elegoo ABS-like Clear is loaded in the printer. \
         Re-slice with the loaded resin's profile, or change the printer's loaded material."
    );
    assert_eq!(error.details.unwrap(), json!({"fileMaterial": "Siraya Fast Grey", "loadedMaterial": "Elegoo ABS-like Clear"}));
    assert!(board.state().commands.is_empty(), "nothing was sent to the printer");
    // allowed anyway, and a matching resin goes through
    let body = json!({"printer": chitu(), "path": path.to_string_lossy(), "loadedMaterial": "Elegoo ABS-like Clear", "allowMaterialMismatch": true});
    assert_eq!(printers::send(&body, &mut |_| {}).unwrap()["material"], json!("Siraya Fast Grey"));
    let body = json!({"printer": chitu(), "path": path.to_string_lossy(), "loadedMaterial": "siraya fast grey"});
    assert_eq!(printers::send(&body, &mut |_| {}).unwrap()["remoteName"], json!("cube-2.ctb"));
}

#[test]
fn file_material_route() {
    let path = fixture("cube.goo");
    let body = printers::file_material(&json!({"path": path.to_string_lossy()})).unwrap();
    assert_eq!(body, json!({"type": "file-material", "path": path.to_string_lossy(), "material": "Siraya Fast Grey"}));
    let error = printers::file_material(&json!({})).unwrap_err();
    assert_eq!(error.code, "invalid_request");
    assert_eq!(error.details.unwrap(), json!({"path": ""}));
}

#[test]
fn control_and_status_all() {
    let _env = env();
    let board = FakeChituBoard::start(&[]);
    let body = printers::control(&json!({"printer": chitu(), "action": "pause"})).unwrap();
    assert_eq!(body["type"], json!("printer-status"));
    assert!(board.state().commands.contains(&"M25".to_string()));
    let error = printers::control(&json!({"printer": chitu(), "action": "explode"})).unwrap_err();
    assert_eq!((error.code, error.message.as_str()), ("invalid_request", "\"action\" must be pause, resume or stop."));
    assert_eq!(error.details.unwrap(), json!({"action": "explode"}));

    let error = printers::status_all(&json!({"printers": "all"})).unwrap_err();
    assert_eq!((error.code, error.message.as_str()), ("invalid_request", "\"printers\" must be a list."));
    assert_eq!(printers::status_all(&json!({"printers": []})).unwrap(), json!({"type": "printer-statuses", "statuses": []}));
    let body = printers::status_all(&json!({"printers": [
        {"id": "a", "ip": "127.0.0.1", "protocol": "chitu"},
        "nonsense",
        {"id": "c", "protocol": "chitu"},
        {"id": "d", "ip": "127.0.0.1", "protocol": "chitu"},
    ]}))
    .unwrap();
    let statuses = body["statuses"].as_array().unwrap();
    assert_eq!(body["type"], json!("printer-statuses"));
    assert_eq!(statuses.len(), 4);
    assert_eq!((statuses[0]["id"].clone(), statuses[0]["ok"].clone(), statuses[0]["state"].clone()), (json!("a"), json!(true), json!("idle")));
    assert_eq!(statuses[1], json!({"id": null, "ok": false, "error": "not a printer"}));
    assert_eq!(statuses[2], json!({"id": "c", "ok": false, "error": "Printer has no IP address"}));
    assert_eq!(statuses[3]["ok"], json!(true));
}

// --------------------------------------------------------------------------
// Fake SDCP printer (WebSocket JSON + HTTP multipart upload on one port)
// --------------------------------------------------------------------------

#[derive(Default)]
struct SdcpState {
    files: Vec<String>,
    uploads: BTreeMap<String, Vec<u8>>,
    commands: Vec<Value>,
    status: Value,
}

struct FakeSdcp {
    state: Arc<Mutex<SdcpState>>,
    running: Arc<AtomicBool>,
}

impl FakeSdcp {
    fn start(files: &[&str]) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let port = listener.local_addr().unwrap().port();
        let state = Arc::new(Mutex::new(SdcpState {
            files: files.iter().map(|f| f.to_string()).collect(),
            status: json!({"CurrentStatus": [0], "PrintInfo": {"Status": 0, "CurrentLayer": 0, "TotalLayer": 0, "Filename": ""}}),
            ..Default::default()
        }));
        let running = Arc::new(AtomicBool::new(true));
        {
            let (state, running) = (state.clone(), running.clone());
            std::thread::spawn(move || {
                while running.load(Ordering::Relaxed) {
                    match listener.accept() {
                        Ok((stream, _)) => {
                            let state = state.clone();
                            std::thread::spawn(move || {
                                let _ = sdcp_connection(stream, state);
                            });
                        }
                        Err(_) => std::thread::sleep(Duration::from_millis(10)),
                    }
                }
            });
        }
        printers::set_ports_for_tests(1, 1, port);
        FakeSdcp { state, running }
    }
}

impl Drop for FakeSdcp {
    fn drop(&mut self) {
        self.running.store(false, Ordering::Relaxed);
    }
}

fn read_head(stream: &mut TcpStream) -> std::io::Result<(String, Vec<u8>)> {
    let mut data = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        if let Some(at) = data.windows(4).position(|w| w == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&data[..at]).into_owned();
            return Ok((head, data[at + 4..].to_vec()));
        }
        let n = stream.read(&mut chunk)?;
        if n == 0 {
            return Err(std::io::ErrorKind::UnexpectedEof.into());
        }
        data.extend_from_slice(&chunk[..n]);
    }
}

fn sdcp_connection(mut stream: TcpStream, state: Arc<Mutex<SdcpState>>) -> std::io::Result<()> {
    stream.set_nonblocking(false)?;
    stream.set_read_timeout(Some(Duration::from_secs(10)))?;
    let (head, rest) = read_head(&mut stream)?;
    if head.starts_with("POST /uploadFile/upload") {
        return sdcp_upload(stream, &head, rest, &state);
    }
    stream.write_all(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: x\r\n\r\n")?;
    let mut buffer = rest;
    let mut chunk = [0u8; 65536];
    loop {
        // one client frame (always masked)
        let frame = loop {
            if buffer.len() >= 2 {
                let mut length = (buffer[1] & 0x7f) as usize;
                let mut at = 2;
                if length == 126 && buffer.len() >= 4 {
                    length = u16::from_be_bytes([buffer[2], buffer[3]]) as usize;
                    at = 4;
                } else if length == 127 && buffer.len() >= 10 {
                    length = u64::from_be_bytes(buffer[2..10].try_into().unwrap()) as usize;
                    at = 10;
                }
                if ((buffer[1] & 0x7f) < 126 || at > 2) && buffer.len() >= at + 4 + length {
                    let mask = buffer[at..at + 4].to_vec();
                    let payload: Vec<u8> = buffer[at + 4..at + 4 + length].iter().enumerate().map(|(i, b)| b ^ mask[i % 4]).collect();
                    let opcode = buffer[0] & 0x0f;
                    buffer.drain(..at + 4 + length);
                    break (opcode, payload);
                }
            }
            let n = stream.read(&mut chunk)?;
            if n == 0 {
                return Ok(());
            }
            buffer.extend_from_slice(&chunk[..n]);
        };
        if frame.0 == 0x8 {
            return Ok(());
        }
        let Ok(request) = serde_json::from_slice::<Value>(&frame.1) else { continue };
        let data = &request["Data"];
        let cmd = data["Cmd"].as_i64().unwrap_or(-1);
        let mainboard = data["MainboardID"].as_str().unwrap_or("").to_string();
        let mut replies = Vec::new();
        let mut result = json!({"Ack": 0});
        {
            let mut s = state.lock().unwrap();
            s.commands.push(data.clone());
            match cmd {
                0 => replies.push(json!({"Topic": format!("sdcp/status/{mainboard}"), "Status": s.status.clone()})),
                258 => {
                    let mut list = vec![json!({"name": "/local/folder", "type": 0})];
                    list.extend(s.files.iter().map(|f| json!({"name": format!("/local/{f}"), "type": 1})));
                    result = json!({"Ack": 0, "FileList": list});
                }
                128 => {
                    s.status = json!({"CurrentStatus": [1], "PrintInfo": {"Status": 1, "CurrentLayer": 0, "TotalLayer": 10, "Filename": data["Data"]["Filename"]}})
                }
                129 => result = json!({"Ack": 1}),
                _ => {}
            }
        }
        replies.push(json!({
            "Topic": format!("sdcp/response/{mainboard}"),
            "Data": {"Cmd": cmd, "RequestID": data["RequestID"], "MainboardID": mainboard, "Data": result},
        }));
        // something unrelated first, as a printer chatters: a notice and a ping
        stream.write_all(&server_frame(0x1, br#"{"Topic":"sdcp/notice/x","Data":{}}"#))?;
        stream.write_all(&server_frame(0x9, b"p"))?;
        for reply in replies {
            stream.write_all(&server_frame(0x1, reply.to_string().as_bytes()))?;
        }
    }
}

fn server_frame(opcode: u8, payload: &[u8]) -> Vec<u8> {
    let mut frame = vec![0x80 | opcode];
    if payload.len() < 126 {
        frame.push(payload.len() as u8);
    } else {
        frame.push(126);
        frame.extend_from_slice(&(payload.len() as u16).to_be_bytes());
    }
    frame.extend_from_slice(payload);
    frame
}

fn sdcp_upload(mut stream: TcpStream, head: &str, mut body: Vec<u8>, state: &Arc<Mutex<SdcpState>>) -> std::io::Result<()> {
    let header = |name: &str| {
        head.lines().find_map(|l| {
            let (k, v) = l.split_once(':')?;
            k.trim().eq_ignore_ascii_case(name).then(|| v.trim().to_string())
        })
    };
    let length: usize = header("content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
    let boundary = header("content-type").and_then(|v| v.split("boundary=").nth(1).map(str::to_string)).unwrap_or_default();
    let mut chunk = [0u8; 65536];
    while body.len() < length {
        let n = stream.read(&mut chunk)?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..n]);
    }
    // the parts
    let delimiter = format!("--{boundary}");
    let mut fields: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let positions: Vec<usize> = {
        let d = delimiter.as_bytes();
        let (mut found, mut at) = (Vec::new(), 0);
        while let Some(p) = body[at..].windows(d.len()).position(|w| w == d) {
            found.push(at + p);
            at += p + d.len();
        }
        found
    };
    for pair in positions.windows(2) {
        let part = &body[pair[0] + delimiter.len() + 2..pair[1] - 2];
        let split = part.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
        let headers = String::from_utf8_lossy(&part[..split]);
        let name = headers.split("name=\"").nth(1).and_then(|r| r.split('"').next()).unwrap_or("").to_string();
        if let Some(filename) = headers.split("filename=\"").nth(1).and_then(|r| r.split('"').next()) {
            fields.insert("__filename".into(), filename.as_bytes().to_vec());
        }
        fields.insert(name, part[split + 4..].to_vec());
    }
    let text = |k: &str| String::from_utf8_lossy(fields.get(k).map(Vec::as_slice).unwrap_or(b"")).into_owned();
    let filename = text("__filename");
    let offset: usize = text("Offset").parse().unwrap_or(0);
    let total: usize = text("TotalSize").parse().unwrap_or(0);
    {
        let mut s = state.lock().unwrap();
        let content = fields.get("File").cloned().unwrap_or_default();
        let file = s.uploads.entry(filename.clone()).or_default();
        let end = offset + content.len();
        file.resize(file.len().max(end), 0);
        file[offset..end].copy_from_slice(&content);
        let done = file.len() >= total;
        let ok = text("S-File-MD5").len() == 32 && text("Check") == "1" && !text("Uuid").is_empty();
        if done && ok {
            s.files.push(filename);
        }
    }
    let reply = br#"{"code":"000000","messages":null,"data":null,"success":true}"#;
    // a chunked reply, as some HTTP servers send
    let mut response = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n".to_vec();
    let (a, b) = reply.split_at(10);
    for piece in [a, b] {
        response.extend_from_slice(format!("{:x}\r\n", piece.len()).as_bytes());
        response.extend_from_slice(piece);
        response.extend_from_slice(b"\r\n");
    }
    response.extend_from_slice(b"0\r\n\r\n");
    stream.write_all(&response)?;
    Ok(())
}

fn sdcp() -> Value {
    json!({"ip": "127.0.0.1", "protocol": "sdcp", "mainboardId": "16ba"})
}

#[test]
fn sdcp_status_files_and_control() {
    let _env = env();
    let fake = FakeSdcp::start(&["old.goo"]);
    let body = printers::status(&json!({"printer": sdcp()})).unwrap();
    assert_eq!(body["status"]["state"], json!("idle"));
    assert_eq!(body["status"]["raw"]["status"]["CurrentStatus"], json!([0]));
    let mut printer = printers::SdcpPrinter::new("127.0.0.1", "16ba", 5.0).unwrap();
    assert_eq!(printer.list_files().unwrap(), vec!["old.goo".to_string()]);
    // the fake refuses pause with Ack 1
    let error = printers::control(&json!({"printer": sdcp(), "action": "pause"})).unwrap_err();
    assert_eq!((error.code, error.message.as_str()), ("printer_error", "Printer rejected command 129 (Ack 1)"));
    let commands = fake.state.lock().unwrap().commands.clone();
    assert!(commands.iter().all(|c| c["MainboardID"] == json!("16ba") && c["RequestID"].as_str().unwrap().len() == 32));
}

#[test]
fn sdcp_send_uploads_with_unique_name_and_starts() {
    let _env = env();
    let fake = FakeSdcp::start(&["cube.goo"]);
    let tmp = TempDir::new();
    let path = tmp.join("cube.goo");
    std::fs::copy(fixture("cube.goo"), &path).unwrap();
    let mut messages = Vec::new();
    let body = json!({"printer": sdcp(), "path": path.to_string_lossy(), "start": true, "loadedMaterial": "Siraya Fast Grey"});
    let result = printers::send(&body, &mut |m| messages.push(m)).unwrap();
    assert_eq!(
        result,
        json!({"type": "printer-sent", "remoteName": "cube-2.goo", "started": true, "bytes": 1024, "material": "Siraya Fast Grey"})
    );
    let state = fake.state.lock().unwrap();
    assert_eq!(state.uploads["cube-2.goo"], std::fs::read(fixture("cube.goo")).unwrap());
    let start = state.commands.iter().find(|c| c["Cmd"] == json!(128)).unwrap();
    assert_eq!(start["Data"], json!({"Filename": "/local/cube-2.goo", "StartLayer": 0}));
    assert!(messages.iter().any(|m| m["message"] == json!("Uploading cube-2.goo") && m["fraction"] == json!(1.0)));
    drop(state);
    // now it's printing: a second send is refused
    let error = printers::send(&body, &mut |_| {}).unwrap_err();
    assert_eq!(error.message, "Printer is homing - layer 0/10; wait for it to finish before uploading.");
}

#[test]
fn sdcp_refused_connection_is_unreachable() {
    let _env = env();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    drop(listener);
    printers::set_ports_for_tests(1, 1, port);
    let error = printers::status(&json!({"printer": sdcp()})).unwrap_err();
    assert_eq!((error.code, error.message.as_str()), ("unreachable", "Nothing answered at that address."));
    assert_eq!(error.status(), 502);
    let body = printers::status_all(&json!({"printers": [{"id": 7, "ip": "127.0.0.1", "protocol": "sdcp", "mainboardId": "x"}]})).unwrap();
    let entry = &body["statuses"][0];
    assert_eq!((entry["id"].clone(), entry["ok"].clone()), (json!(7), json!(false)));
    let text = entry["error"].as_str().unwrap();
    assert!(text.contains("10061") || text.contains("refused"), "{text}");
}
