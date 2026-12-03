//! Errors, with the codes the HTTP API answers with (docs/ENGINE.md: invalid_request, failed, ...).

use serde_json::Value;
use std::fmt;

#[derive(Debug, Clone)]
pub struct EngineError {
    /// API error code: invalid_request, failed, canceled, not_found, printer_error, unreachable, material_mismatch
    pub code: &'static str,
    pub message: String,
    /// extra fields for the error body's "details" (e.g. fileMaterial / loadedMaterial)
    pub details: Option<Value>,
}

impl EngineError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into(), details: None }
    }
    pub fn with_details(mut self, details: Value) -> Self {
        self.details = Some(details);
        self
    }
    /// Bad settings or a mesh that doesn't fit: the slicer can't do it (422 "failed", as in Python).
    pub fn config(message: impl Into<String>) -> Self {
        Self::new("failed", message)
    }
    pub fn mesh(message: impl Into<String>) -> Self {
        Self::new("failed", message)
    }
    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new("invalid_request", message)
    }
    pub fn printer(message: impl Into<String>) -> Self {
        Self::new("printer_error", message)
    }
    pub fn unreachable(message: impl Into<String>) -> Self {
        Self::new("unreachable", message)
    }
    pub fn canceled() -> Self {
        Self::new("canceled", "canceled")
    }
    /// The HTTP status for this error (engine.py's table).
    pub fn status(&self) -> u16 {
        match self.code {
            "invalid_request" | "invalid_json" => 400,
            "unauthorized" => 401,
            "not_found" => 404,
            "method_not_allowed" => 405,
            "material_mismatch" => 409,
            "printer_error" | "unreachable" => 502,
            "canceled" => 499,
            _ => 422,
        }
    }
}

impl fmt::Display for EngineError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for EngineError {}

impl From<std::io::Error> for EngineError {
    fn from(e: std::io::Error) -> Self {
        Self::new("failed", e.to_string())
    }
}

pub type Result<T> = std::result::Result<T, EngineError>;
