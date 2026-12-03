//! Elegoo GOO, as Python's formats/goo.py writes it (the date in the header differs, of course).

use super::binary::{sized_ascii, ByteWriter};
use crate::config::PrintConfig;
use crate::layer::{Layer, Run};
use crate::preview::{encode_goo, Picture};

pub const PREVIEW_SIZES: [(u32, u32); 2] = [(116, 116), (290, 290)];
const MAGIC_TAG: [u8; 8] = [0x07, 0x00, 0x00, 0x00, 0x44, 0x4C, 0x50, 0x00];
const DELIMITER: [u8; 2] = [0x0D, 0x0A];
const ENDING: [u8; 11] = [0x00, 0x00, 0x00, 0x07, 0x00, 0x00, 0x00, 0x44, 0x4C, 0x50, 0x00];
const HEADER_SIZE: u64 = 0x2FB95;

pub struct GooLayer {
    pub z_mm: f64,
    pub exposure_s: f64,
    pub rest_before_lift_s: f64,
    pub rest_after_lift_s: f64,
    pub after_retract_s: f64,
    pub lift_distance_mm: f64,
    pub lift_speed_mm_min: f64,
    pub lift_distance2_mm: f64,
    pub lift_speed2_mm_min: f64,
    pub retract_distance_mm: f64,
    pub retract_speed_mm_min: f64,
    pub retract_distance2_mm: f64,
    pub retract_speed2_mm_min: f64,
    pub light_pwm: u32,
    pub data: Vec<u8>,
}

pub fn encode_rle(runs: &[Run]) -> Vec<u8> {
    let mut data = Vec::new();
    let mut last: i32 = 0;
    fn add(data: &mut Vec<u8>, last: &mut i32, length: u64, value: u8) {
        if length == 0 {
            return;
        }
        let v = value as i32;
        let diff = v - *last;
        let chunk_type: u8;
        if v == 0 {
            chunk_type = 0b00;
        } else if v == 0xFF {
            chunk_type = 0b11;
        } else if !data.is_empty() && diff.abs() <= 15 {
            if length > 255 {
                add(data, last, 255, value);
                add(data, last, length - 255, value);
                return;
            }
            data.push((0b10 << 6) | (((diff < 0) as u8) << 5) | (((length != 1) as u8) << 4) | diff.unsigned_abs() as u8);
            if length != 1 {
                data.push(length as u8);
            }
            *last = v;
            return;
        } else {
            chunk_type = 0b01;
        }
        let size_code: u8 = if length <= 0xF {
            0
        } else if length <= 0xFFF {
            1
        } else if length <= 0xF_FFFF {
            2
        } else if length <= 0xFFF_FFFF {
            3
        } else {
            add(data, last, 0xFFF_FFFF, value);
            add(data, last, length - 0xFFF_FFFF, value);
            return;
        };
        let l = length as u32;
        data.push((chunk_type << 6) | (size_code << 4) | (l & 0x0F) as u8);
        if chunk_type == 0b01 {
            data.push(value);
        }
        match size_code {
            1 => data.push((l >> 4) as u8),
            2 => data.extend_from_slice(&[(l >> 12) as u8, (l >> 4) as u8]),
            3 => data.extend_from_slice(&[(l >> 20) as u8, (l >> 12) as u8, (l >> 4) as u8]),
            _ => {}
        }
        *last = v;
    }
    for r in runs {
        add(&mut data, &mut last, r.length, r.value);
    }
    data
}

pub fn encode_layer(index: usize, layer: &Layer, c: &PrintConfig) -> GooLayer {
    let bottom = index < c.bottom_layers as usize;
    GooLayer {
        z_mm: c.layer_height_mm * (index + 1) as f64,
        exposure_s: if bottom { c.bottom_exposure_time_s } else { c.exposure_time_s },
        rest_before_lift_s: c.rest_before_lift_s,
        rest_after_lift_s: c.rest_after_lift_s,
        after_retract_s: c.wait_after_retract_s,
        lift_distance_mm: c.lift_distance_for(bottom),
        lift_speed_mm_min: c.lift_speed_for(bottom),
        lift_distance2_mm: c.lift_distance2_mm,
        lift_speed2_mm_min: c.lift_speed2_mm_min,
        retract_distance_mm: c.retract_distance_for(bottom),
        retract_speed_mm_min: c.retract_speed_for(bottom),
        retract_distance2_mm: c.retract_distance2_mm,
        retract_speed2_mm_min: c.retract_speed2_mm_min,
        light_pwm: if bottom { c.bottom_light_pwm } else { c.light_pwm },
        data: encode_rle(&layer.runs()),
    }
}

fn or(a: f64, b: f64) -> f64 {
    if a != 0.0 { a } else { b }
}

/// The whole file. previews: PREVIEW_SIZES, small then big. `now` is the header's date.
pub fn write(c: &PrintConfig, layers: &[GooLayer], material_mm3: f64, previews: &[Picture], now: &str) -> Vec<u8> {
    let mut w = ByteWriter::new();
    let n = layers.len();
    w.bytes(&sized_ascii("V3.0", 4));
    w.bytes(&MAGIC_TAG);
    w.bytes(&sized_ascii("resin-slicer", 32));
    w.bytes(&sized_ascii("0.1.0", 24));
    w.bytes(&sized_ascii(now, 24));
    w.bytes(&sized_ascii(&c.machine_name, 32));
    w.bytes(&sized_ascii("Default", 32));
    w.bytes(&sized_ascii(&c.resin_name, 32));
    w.u16_be(0);
    w.u16_be(0);
    w.u16_be(0);
    w.bytes(&encode_goo(&previews[0]));
    w.bytes(&DELIMITER);
    w.bytes(&encode_goo(&previews[1]));
    w.bytes(&DELIMITER);
    w.u32_be(n as u64);
    w.u16_be(c.resolution_x);
    w.u16_be(c.resolution_y);
    w.bool(false);
    w.bool(false);
    w.f32_be(c.size_x_mm);
    w.f32_be(c.size_y_mm);
    w.f32_be(c.size_z_mm);
    w.f32_be(c.layer_height_mm);
    w.f32_be(c.exposure_time_s);
    w.u8(1);
    w.f32_be(0.0);
    w.f32_be(c.rest_before_lift_s);
    w.f32_be(c.rest_after_lift_s);
    w.f32_be(c.wait_after_retract_s);
    w.f32_be(c.rest_before_lift_s);
    w.f32_be(c.rest_after_lift_s);
    w.f32_be(c.wait_after_retract_s);
    w.f32_be(c.bottom_exposure_time_s);
    w.u32_be(c.bottom_layers as u64);
    w.f32_be(c.lift_distance_mm);
    w.f32_be(c.lift_speed_mm_min);
    w.f32_be(or(c.lift_distance2_mm, c.lift_distance_mm));
    w.f32_be(or(c.lift_speed2_mm_min, c.lift_speed_mm_min));
    w.f32_be(c.retract_distance_mm);
    w.f32_be(c.retract_speed_mm_min);
    w.f32_be(or(c.retract_distance2_mm, c.retract_distance_mm));
    w.f32_be(or(c.retract_speed2_mm_min, c.retract_speed_mm_min));
    for _ in 0..8 {
        w.f32_be(0.0);
    }
    w.u16_be(c.bottom_light_pwm);
    w.u16_be(c.light_pwm);
    w.bool(false);
    w.u32_be(c.estimate_print_seconds(n) as u64);
    w.f32_be(material_mm3);
    w.f32_be(material_mm3 / 1000.0 * c.resin_density_g_ml);
    w.f32_be(0.0);
    w.bytes(&sized_ascii("$", 8));
    w.u32_be(HEADER_SIZE);
    w.bool(true);
    w.u16_be(c.transition_layers);
    for l in layers {
        w.u16_be(0);
        w.f32_be(200.0);
        w.f32_be(l.z_mm);
        w.f32_be(l.exposure_s);
        w.f32_be(0.0);
        for v in [
            l.rest_before_lift_s,
            l.rest_after_lift_s,
            l.after_retract_s,
            l.lift_distance_mm,
            l.lift_speed_mm_min,
            l.lift_distance2_mm,
            l.lift_speed2_mm_min,
            l.retract_distance_mm,
            l.retract_speed_mm_min,
            l.retract_distance2_mm,
            l.retract_speed2_mm_min,
        ] {
            w.f32_be(v);
        }
        w.u16_be(l.light_pwm);
        w.bytes(&DELIMITER);
        w.u32_be(l.data.len() as u64 + 2);
        w.u8(0x55);
        w.bytes(&l.data);
        let sum = l.data.iter().fold(0u8, |s, &b| s.wrapping_add(b));
        w.u8(!sum);
        w.bytes(&DELIMITER);
    }
    w.bytes(&ENDING);
    w.data
}
