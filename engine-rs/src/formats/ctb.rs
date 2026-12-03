//! ChiTu CTB v5 (encrypted settings), as Python's formats/ctb.py writes it, byte for byte.

use super::binary::{align, u32le, ByteWriter};
use crate::config::PrintConfig;
use crate::layer::{Layer, Run};
use crate::preview::{encode_ctb, Picture};
use aes::cipher::{BlockEncrypt, KeyInit};
use sha2::{Digest, Sha256};

pub const PREVIEW_SIZES: [(u32, u32); 2] = [(400, 300), (200, 125)];
const FORMAT_VERSION: u64 = 5;
const PAGE_SIZE: u64 = 1 << 32;
const DEFAULT_XOR_KEY: u64 = 0x67;
const DISCLAIMER: &str = "Layout and record format for the ctb and cbddlp file types are the copyrighted programs or codes of CBD Technology (China) Inc..The Customer or User shall not in any manner reproduce, distribute, modify, decompile, disassemble, decrypt, extract, reverse engineer, lease, assign, or sublicense the said programs or codes.";
const ENCRYPT_KEY: [u8; 32] = [
    0xD0, 0x5B, 0x8E, 0x33, 0x71, 0xDE, 0x3D, 0x1A, 0xE5, 0x4F, 0x22, 0xDD, 0xDF, 0x5B, 0xFD, 0x94, 0xAB, 0x5D, 0x64, 0x3A, 0x9D, 0x7E, 0xBF, 0xAF, 0x42, 0x03, 0xF3, 0x10, 0xD8, 0x52, 0x2A, 0xEA,
];
const ENCRYPT_IV: [u8; 16] = [0x0F, 0x01, 0x0A, 0x05, 0x05, 0x0B, 0x06, 0x07, 0x08, 0x06, 0x0A, 0x0C, 0x0C, 0x0D, 0x09, 0x0F];

/// One layer, coded and ready to write (what each slicing thread hands back).
pub struct CtbLayer {
    pub position_z_mm: f64,
    pub exposure_s: f64,
    pub lift_height_mm: f64,
    pub lift_speed_mm_min: f64,
    pub lift_height2_mm: f64,
    pub lift_speed2_mm_min: f64,
    pub retract_speed_mm_min: f64,
    pub retract_height2_mm: f64,
    pub retract_speed2_mm_min: f64,
    pub rest_before_lift_s: f64,
    pub rest_after_lift_s: f64,
    pub rest_after_retract_s: f64,
    pub light_pwm: f64,
    pub data: Vec<u8>,
}

pub fn encode_rle(runs: &[Run]) -> Vec<u8> {
    let mut out = Vec::new();
    for r in runs {
        add_run(&mut out, r.length, r.value);
    }
    out
}

fn add_run(out: &mut Vec<u8>, mut length: u64, value: u8) {
    if length == 0 {
        return;
    }
    while length > 0x0FFF_FFFF {
        add_run(out, 0x0FFF_FFFF, value);
        length -= 0x0FFF_FFFF;
    }
    out.push((value >> 1) | if length > 1 { 0x80 } else { 0 });
    if length <= 1 {
        return;
    }
    let l = length as u32;
    if l <= 0x7F {
        out.push(l as u8);
    } else if l <= 0x3FFF {
        out.extend_from_slice(&[((l >> 8) | 0x80) as u8, l as u8]);
    } else if l <= 0x1F_FFFF {
        out.extend_from_slice(&[((l >> 16) | 0xC0) as u8, (l >> 8) as u8, l as u8]);
    } else {
        out.extend_from_slice(&[((l >> 24) | 0xE0) as u8, (l >> 16) as u8, (l >> 8) as u8, l as u8]);
    }
}

pub fn encode_layer(index: usize, layer: &Layer, c: &PrintConfig) -> CtbLayer {
    let bottom = index < c.bottom_layers as usize;
    CtbLayer {
        position_z_mm: c.layer_height_mm * (index + 1) as f64,
        exposure_s: if bottom { c.bottom_exposure_time_s } else { c.exposure_time_s },
        lift_height_mm: c.lift_distance_for(bottom),
        lift_speed_mm_min: c.lift_speed_for(bottom),
        lift_height2_mm: c.lift_distance2_mm,
        lift_speed2_mm_min: c.lift_speed2_mm_min,
        retract_speed_mm_min: c.retract_speed_for(bottom),
        retract_height2_mm: c.retract_distance2_mm,
        retract_speed2_mm_min: c.retract_speed2_mm_min,
        rest_before_lift_s: c.rest_before_lift_s,
        rest_after_lift_s: c.rest_after_lift_s,
        rest_after_retract_s: c.wait_after_retract_s,
        light_pwm: if bottom { c.bottom_light_pwm } else { c.light_pwm } as f64,
        data: encode_rle(&layer.runs()),
    }
}

fn encrypt(data: &[u8]) -> Vec<u8> {
    let pad = 32;
    let mut len = data.len().div_ceil(pad) * pad;
    if len == 0 {
        len = pad;
    }
    let mut buf = data.to_vec();
    buf.resize(len, 0);
    let cipher = aes::Aes256::new(&ENCRYPT_KEY.into());
    let mut prev = ENCRYPT_IV;
    for block in buf.chunks_exact_mut(16) {
        for (b, p) in block.iter_mut().zip(prev.iter()) {
            *b ^= p;
        }
        let ga = aes::Block::from_mut_slice(block);
        cipher.encrypt_block(ga);
        prev.copy_from_slice(block);
    }
    buf
}

fn xor_layer(data: &mut [u8], seed: u64, layer: u64) {
    let init = (seed.wrapping_mul(0x2D83_CDAC).wrapping_add(0xD8A8_3423)) & 0xFFFF_FFFF;
    let mut key = ((layer.wrapping_mul(0x1E15_30CD).wrapping_add(0xEC3D_47CD) & 0xFFFF_FFFF).wrapping_mul(init)) & 0xFFFF_FFFF;
    let mut index = 0;
    for b in data.iter_mut() {
        *b ^= (key >> (8 * index)) as u8;
        index += 1;
        if index & 3 == 0 {
            key = (key + init) & 0xFFFF_FFFF;
            index = 0;
        }
    }
}

fn section(w: &mut ByteWriter, offset: u64, size: u64) {
    w.u32_le(offset);
    w.u32_le(size);
}
fn section_bytes(offset: u64, size: u64) -> Vec<u8> {
    [u32le(offset), u32le(size)].concat()
}
fn section_rev(offset: u64, size: u64) -> Vec<u8> {
    [u32le(size), u32le(offset)].concat()
}

struct Settings {
    w: ByteWriter,
    layer_table_offset: usize,
    large_preview_offset: usize,
    small_preview_offset: usize,
    machine_name_section: usize,
    disclaimer_section: usize,
    resin_offset: usize,
}

fn build_settings(c: &PrintConfig, layer_count: usize, material_mm3: f64) -> Settings {
    let mut s = ByteWriter::new();
    s.u64_le(0); // checksum
    let layer_table_offset = s.reserve(4);
    s.f32_le(c.size_x_mm);
    s.f32_le(c.size_y_mm);
    s.f32_le(c.size_z_mm);
    s.u32_le(0);
    s.u32_le(0);
    s.f32_le(c.layer_height_mm * layer_count as f64);
    s.f32_le(c.layer_height_mm);
    s.f32_le(c.exposure_time_s);
    s.f32_le(c.bottom_exposure_time_s);
    s.f32_le(0.0);
    s.u32_le(c.bottom_layers as u64);
    s.u32_le(c.resolution_x as u64);
    s.u32_le(c.resolution_y as u64);
    s.u32_le(layer_count as u64);
    let large_preview_offset = s.reserve(4);
    let small_preview_offset = s.reserve(4);
    s.u32_le(c.estimate_print_seconds(layer_count) as u64);
    s.u32_le(1);
    s.f32_le(c.lift_distance_mm);
    s.f32_le(c.lift_speed_mm_min);
    s.f32_le(if c.lift_distance2_mm != 0.0 { c.lift_distance2_mm } else { c.lift_distance_mm });
    s.f32_le(if c.lift_speed2_mm_min != 0.0 { c.lift_speed2_mm_min } else { c.lift_speed_mm_min });
    s.f32_le(c.retract_speed_mm_min);
    s.f32_le(material_mm3 / 1000.0);
    s.f32_le(material_mm3 / 1000.0 * c.resin_density_g_ml);
    s.f32_le(0.0);
    s.f32_le(0.0);
    s.u32_le(1);
    s.u16_le(c.light_pwm);
    s.u16_le(c.bottom_light_pwm);
    s.u32_le(DEFAULT_XOR_KEY);
    s.f32_le(4.0);
    s.f32_le(320.0);
    for _ in 0..5 {
        s.f32_le(0.0);
    }
    let machine_name_section = s.reserve(8);
    s.u8(7);
    s.u16_le(0);
    s.u8(0x40);
    s.u32_le(0);
    s.u32_le(0);
    s.f32_le(c.wait_after_retract_s);
    s.f32_le(0.0);
    s.u32_le(c.transition_layers as u64);
    s.f32_le(c.retract_speed_mm_min);
    s.f32_le(90.0);
    s.u32_le(0);
    s.f32_le(4.0);
    s.u32_le(0);
    s.f32_le(4.0);
    s.f32_le(c.wait_after_retract_s);
    s.f32_le(0.0);
    s.f32_le(0.0);
    s.f32_le(1.5);
    s.reserve(8);
    s.u32_le(4);
    s.u32_le(layer_count.saturating_sub(1) as u64);
    s.reserve(16);
    let disclaimer_section = s.reserve(8);
    s.u32_le(0);
    let resin_offset = s.reserve(4);
    s.reserve(8);
    Settings { w: s, layer_table_offset, large_preview_offset, small_preview_offset, machine_name_section, disclaimer_section, resin_offset }
}

fn write_preview(w: &mut ByteWriter, p: &Picture) {
    w.u32_le(p.width as u64);
    w.u32_le(p.height as u64);
    let sec = w.reserve(8);
    w.reserve(16);
    let data = encode_ctb(p);
    let offset = w.pos();
    w.bytes(&data);
    w.write_at(sec, &section_bytes(offset as u64, data.len() as u64));
}

fn write_string_section_rev(w: &mut ByteWriter, patch: usize, value: &str) {
    let raw = value.as_bytes();
    let offset = w.pos();
    w.bytes(raw);
    w.write_at(patch, &section_rev(offset as u64, raw.len() as u64));
}

fn write_resin(w: &mut ByteWriter, c: &PrintConfig) {
    w.u32_be(0);
    w.bytes(&[64, 64, 64, 255]);
    let machine_address = w.reserve(4);
    let resin_type = w.reserve(8);
    let resin_name = w.reserve(8);
    let machine_size = w.reserve(4);
    w.f32_le(c.resin_density_g_ml);
    w.u32_le(0);
    let machine = c.machine_name.as_bytes();
    let machine_pos = w.pos();
    w.bytes(machine);
    w.write_at(machine_address, &u32le(machine_pos as u64));
    w.write_at(machine_size, &u32le(machine.len() as u64));
    write_string_section_rev(w, resin_type, "Normal");
    write_string_section_rev(w, resin_name, &c.resin_name);
}

fn write_layer(w: &mut ByteWriter, l: &CtbLayer, index: usize, page: u64) {
    w.u32_le(0x58);
    w.f32_le(l.position_z_mm);
    w.f32_le(l.exposure_s);
    w.f32_le(0.0);
    let layer_offset = w.reserve(4);
    w.u32_le(page);
    w.u32_le(l.data.len() as u64);
    w.u32_le(0);
    section(w, 0, 0);
    for v in [
        l.lift_height_mm,
        l.lift_speed_mm_min,
        l.lift_height2_mm,
        l.lift_speed2_mm_min,
        l.retract_speed_mm_min,
        l.retract_height2_mm,
        l.retract_speed2_mm_min,
        l.rest_before_lift_s,
        l.rest_after_lift_s,
        l.rest_after_retract_s,
        l.light_pwm,
    ] {
        w.f32_le(v);
    }
    w.u32_le(0);
    let data_pos = w.pos();
    w.write_at(layer_offset, &u32le(data_pos as u64));
    let mut enc = l.data.clone();
    xor_layer(&mut enc, DEFAULT_XOR_KEY, index as u64);
    w.bytes(&enc);
}

/// The whole file. previews: PREVIEW_SIZES, big then small.
pub fn write(c: &PrintConfig, layers: &[CtbLayer], material_mm3: f64, previews: &[Picture]) -> Vec<u8> {
    let mut w = ByteWriter::new();
    w.u32_le(0x12FD_0107);
    let settings_section = w.reserve(8);
    w.u32_le(0);
    w.u32_le(FORMAT_VERSION);
    let signature_section = w.reserve(8);
    w.u32_le(0);
    w.u16_le(1);
    w.u16_le(1);
    w.u32_le(0);
    w.u32_le(0x2A);
    w.u32_le(0);

    let settings_offset = w.pos();
    let mut s = build_settings(c, layers.len(), material_mm3);
    let settings_slot = w.reserve(align(s.w.pos(), 32));

    let mut machine_name = c.machine_name.as_bytes().to_vec();
    machine_name.push(0);
    let machine_name_pos = w.pos();
    w.bytes(&machine_name);
    s.w.write_at(s.machine_name_section, &section_bytes(machine_name_pos as u64, machine_name.len() as u64));

    let disclaimer_pos = w.pos();
    w.bytes(DISCLAIMER.as_bytes());
    s.w.write_at(s.disclaimer_section, &section_bytes(disclaimer_pos as u64, DISCLAIMER.len() as u64));

    s.w.write_at(s.resin_offset, &u32le(w.pos() as u64));
    write_resin(&mut w, c);
    s.w.write_at(s.large_preview_offset, &u32le(w.pos() as u64));
    write_preview(&mut w, &previews[0]);
    s.w.write_at(s.small_preview_offset, &u32le(w.pos() as u64));
    write_preview(&mut w, &previews[1]);
    s.w.write_at(s.layer_table_offset, &u32le(w.pos() as u64));
    let refs = w.reserve(16 * layers.len());

    let enc_settings = encrypt(&s.w.data);
    w.write_at(settings_slot, &enc_settings);
    w.write_at(settings_section, &section_rev(settings_offset as u64, enc_settings.len() as u64));

    let signature = encrypt(&Sha256::digest(0u64.to_le_bytes()));
    w.u32_le(0x4220_52FA);
    w.u32_le(0);
    let sig_pos = w.pos();
    w.bytes(&signature);
    w.write_at(signature_section, &section_rev(sig_pos as u64, signature.len() as u64));
    w.u32_le(0x6D42_32B3);

    for (i, l) in layers.iter().enumerate() {
        let cursor = w.pos() as u64;
        let page = cursor / PAGE_SIZE;
        let mut r = Vec::with_capacity(16);
        r.extend_from_slice(&u32le(cursor % PAGE_SIZE));
        r.extend_from_slice(&u32le(page));
        r.extend_from_slice(&u32le(0x58));
        r.extend_from_slice(&u32le(0));
        w.write_at(refs + i * 16, &r);
        write_layer(&mut w, l, i, page);
    }
    w.data
}
