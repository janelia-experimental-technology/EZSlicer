//! Byte writer with reserve-and-patch (Python: formats/binary.py).

#[derive(Default)]
pub struct ByteWriter {
    pub data: Vec<u8>,
}

impl ByteWriter {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn pos(&self) -> usize {
        self.data.len()
    }
    pub fn reserve(&mut self, size: usize) -> usize {
        let at = self.data.len();
        self.data.resize(at + size, 0);
        at
    }
    pub fn write_at(&mut self, offset: usize, payload: &[u8]) {
        self.data[offset..offset + payload.len()].copy_from_slice(payload);
    }
    pub fn bytes(&mut self, b: &[u8]) {
        self.data.extend_from_slice(b);
    }
    pub fn u8(&mut self, v: u8) {
        self.data.push(v);
    }
    pub fn bool(&mut self, v: bool) {
        self.data.push(v as u8);
    }
    pub fn u16_le(&mut self, v: u32) {
        self.data.extend_from_slice(&(v as u16).to_le_bytes());
    }
    pub fn u16_be(&mut self, v: u32) {
        self.data.extend_from_slice(&(v as u16).to_be_bytes());
    }
    pub fn u32_le(&mut self, v: u64) {
        self.data.extend_from_slice(&(v as u32).to_le_bytes());
    }
    pub fn u32_be(&mut self, v: u64) {
        self.data.extend_from_slice(&(v as u32).to_be_bytes());
    }
    pub fn u64_le(&mut self, v: u64) {
        self.data.extend_from_slice(&v.to_le_bytes());
    }
    pub fn f32_le(&mut self, v: f64) {
        self.data.extend_from_slice(&(v as f32).to_le_bytes());
    }
    pub fn f32_be(&mut self, v: f64) {
        self.data.extend_from_slice(&(v as f32).to_be_bytes());
    }
}

/// ASCII cut or zero-padded to `size` bytes (non-ASCII becomes '?', as Python's errors="replace").
pub fn sized_ascii(text: &str, size: usize) -> Vec<u8> {
    let mut raw: Vec<u8> = text.chars().map(|c| if c.is_ascii() { c as u8 } else { b'?' }).take(size).collect();
    raw.resize(size, 0);
    raw
}

pub fn align(value: usize, boundary: usize) -> usize {
    value.div_ceil(boundary) * boundary
}

pub fn u32le(v: u64) -> [u8; 4] {
    (v as u32).to_le_bytes()
}
