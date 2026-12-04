//! EZSlicer's resin engine in Rust: the same HTTP API 1.0 as the Python engine
//! (resin_slicer/engine.py, docs/ENGINE.md), much faster, on every core.

pub mod api;
pub mod config;
pub mod error;
pub mod formats;
pub mod hollow;
pub mod layer;
pub mod mesh;
pub mod pipeline;
pub mod preview;
pub mod printers;
pub mod server;
pub mod slicing;
pub mod supports;

pub const ENGINE_ID: &str = "ezslicer";
pub const API_VERSION: &str = "1.0";
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
