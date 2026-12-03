//! ezslicer-engine --engine [--host 127.0.0.1] [--port 0] [--parent-pid N]
//! ezslicer-engine --version
//!
//! Set JET_ENGINE_TOKEN first. Prints {"engine","version","api","port"} on stdout, then serves
//! until the process that started it exits (docs/ENGINE.md).

fn arg(args: &[String], name: &str) -> Option<String> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned()
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|a| a == "--version") {
        println!("{}", ezslicer::server::version_json());
        return;
    }
    if !args.iter().any(|a| a == "--engine") {
        eprintln!("usage: ezslicer-engine --engine [--host 127.0.0.1] [--port 0] [--parent-pid N]   (JET_ENGINE_TOKEN must be set)");
        std::process::exit(2);
    }
    let token = std::env::var("JET_ENGINE_TOKEN").unwrap_or_default();
    if token.is_empty() {
        eprintln!("ezslicer-engine: set JET_ENGINE_TOKEN to a secret first");
        std::process::exit(2);
    }
    let host = arg(&args, "--host").or_else(|| std::env::var("EZSLICER_ENGINE_HOST").ok()).unwrap_or_else(|| "127.0.0.1".into());
    let port: u16 = arg(&args, "--port").or_else(|| std::env::var("EZSLICER_ENGINE_PORT").ok()).and_then(|p| p.parse().ok()).unwrap_or(0);
    let parent = arg(&args, "--parent-pid")
        .or_else(|| std::env::var("JET_ENGINE_PARENT_PID").ok())
        .and_then(|p| p.parse::<u32>().ok())
        .or_else(ezslicer::server::parent_pid);
    if let Err(e) = ezslicer::server::serve(&host, port, token, parent) {
        eprintln!("ezslicer-engine: {e}");
        std::process::exit(1);
    }
}
