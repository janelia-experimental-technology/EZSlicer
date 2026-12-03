//! Minimal PNG writer (grey 8-bit, and RGB for tests): what Python's to_png_bytes writes.

use flate2::write::ZlibEncoder;
use flate2::Compression;
use std::io::Write;

fn chunk(out: &mut Vec<u8>, tag: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(tag);
    out.extend_from_slice(data);
    let mut h = crc32fast::Hasher::new();
    h.update(tag);
    h.update(data);
    out.extend_from_slice(&h.finalize().to_be_bytes());
}

/// raw: one filter byte (0) then `width` grey bytes, per row.
pub fn grey_png(width: u32, height: u32, raw: &[u8]) -> Vec<u8> {
    encode(width, height, 0, raw)
}

fn encode(width: u32, height: u32, color_type: u8, raw: &[u8]) -> Vec<u8> {
    let mut z = ZlibEncoder::new(Vec::with_capacity(raw.len() / 20 + 64), Compression::fast());
    z.write_all(raw).expect("memory");
    let compressed = z.finish().expect("memory");
    let mut out = Vec::with_capacity(compressed.len() + 64);
    out.extend_from_slice(b"\x89PNG\r\n\x1a\n");
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.extend_from_slice(&[8, color_type, 0, 0, 0]);
    chunk(&mut out, b"IHDR", &ihdr);
    chunk(&mut out, b"IDAT", &compressed);
    chunk(&mut out, b"IEND", &[]);
    out
}
