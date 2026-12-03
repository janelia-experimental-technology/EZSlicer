//! The printer's preview pictures (Python: resin_slicer/preview.py): the parts seen from the
//! front right and a little above, lit from above, filling the picture.

use crate::mesh::Triangle;

pub const MODEL_RGB: [u8; 3] = [146, 128, 244];
pub const BACKGROUND_RGB: [u8; 3] = [24, 26, 33];
const MAX_TRIANGLES: usize = 300_000;
const YAW_DEG: f64 = 35.0;
const PITCH_DEG: f64 = 32.0;
const MARGIN: f64 = 0.08;

#[derive(Clone, Debug)]
pub struct Picture {
    pub width: u32,
    pub height: u32,
    /// RGB, rows from the top
    pub pixels: Vec<u8>,
}

pub fn blank(width: u32, height: u32) -> Picture {
    let mut pixels = Vec::with_capacity((width * height * 3) as usize);
    for _ in 0..width * height {
        pixels.extend_from_slice(&BACKGROUND_RGB);
    }
    Picture { width, height, pixels }
}

fn unit(v: [f64; 3]) -> [f64; 3] {
    let l = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    let l = if l == 0.0 { 1.0 } else { l };
    [v[0] / l, v[1] / l, v[2] / l]
}

pub fn render(triangles: &[Triangle], width: u32, height: u32) -> Picture {
    let mut pic = blank(width, height);
    if triangles.is_empty() || width == 0 || height == 0 {
        return pic;
    }
    let (yaw, pitch) = (YAW_DEG.to_radians(), PITCH_DEG.to_radians());
    let eye = [yaw.sin() * pitch.cos(), -yaw.cos() * pitch.cos(), pitch.sin()];
    let right = unit([yaw.cos(), yaw.sin(), 0.0]);
    let up = unit([eye[1] * right[2] - eye[2] * right[1], eye[2] * right[0] - eye[0] * right[2], eye[0] * right[1] - eye[1] * right[0]]);
    let light = unit([eye[0] - 0.35, eye[1] + 0.2, eye[2] + 0.9]);
    let step = triangles.len().div_ceil(MAX_TRIANGLES).max(1);
    let tris: Vec<&Triangle> = triangles.iter().step_by(step).collect();

    let (mut min_sx, mut min_sy, mut max_sx, mut max_sy) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
    for t in &tris {
        for p in t.iter() {
            let sx = p[0] * right[0] + p[1] * right[1] + p[2] * right[2];
            let sy = p[0] * up[0] + p[1] * up[1] + p[2] * up[2];
            min_sx = min_sx.min(sx);
            max_sx = max_sx.max(sx);
            min_sy = min_sy.min(sy);
            max_sy = max_sy.max(sy);
        }
    }
    let (w, h) = (width as f64, height as f64);
    let span_x = (max_sx - min_sx).max(1e-6);
    let span_y = (max_sy - min_sy).max(1e-6);
    let scale = (w * (1.0 - 2.0 * MARGIN) / span_x).min(h * (1.0 - 2.0 * MARGIN) / span_y);
    let off_x = w / 2.0 - (min_sx + max_sx) / 2.0 * scale;
    let off_y = h / 2.0 + (min_sy + max_sy) / 2.0 * scale;

    let mut depth = vec![f64::INFINITY; (width * height) as usize];
    let shade = |level: i64| -> [u8; 3] {
        let k = level as f64 / 64.0;
        [(MODEL_RGB[0] as f64 * k).min(255.0) as u8, (MODEL_RGB[1] as f64 * k).min(255.0) as u8, (MODEL_RGB[2] as f64 * k).min(255.0) as u8]
    };
    let proj = |p: &[f64; 3]| -> (f64, f64, f64) {
        (
            (p[0] * right[0] + p[1] * right[1] + p[2] * right[2]) * scale + off_x,
            off_y - (p[0] * up[0] + p[1] * up[1] + p[2] * up[2]) * scale,
            -(p[0] * eye[0] + p[1] * eye[1] + p[2] * eye[2]),
        )
    };
    let wi = width as i64;
    for t in tris {
        let [a, b, q] = t;
        let n1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let n2 = [q[0] - a[0], q[1] - a[1], q[2] - a[2]];
        let n = [n1[1] * n2[2] - n1[2] * n2[1], n1[2] * n2[0] - n1[0] * n2[2], n1[0] * n2[1] - n1[1] * n2[0]];
        let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
        if len == 0.0 {
            continue;
        }
        let lambert = (n[0] * light[0] + n[1] * light[1] + n[2] * light[2]).abs() / len;
        let rgb = shade(((0.38 + 0.72 * lambert) * 64.0) as i64);
        let (p0x, p0y, d0) = proj(a);
        let (p1x, p1y, d1) = proj(b);
        let (p2x, p2y, d2) = proj(q);
        let x0 = (p0x.min(p1x).min(p2x) as i64).max(0);
        let x1 = (p0x.max(p1x).max(p2x) as i64).min(wi - 1);
        let y0 = (p0y.min(p1y).min(p2y) as i64).max(0);
        let y1 = (p0y.max(p1y).max(p2y) as i64).min(height as i64 - 1);
        if x0 > x1 || y0 > y1 {
            continue;
        }
        let area = (p1x - p0x) * (p2y - p0y) - (p2x - p0x) * (p1y - p0y);
        let mut put = |i: usize, d: f64| {
            if d < depth[i] {
                depth[i] = d;
                pic.pixels[i * 3..i * 3 + 3].copy_from_slice(&rgb);
            }
        };
        if area.abs() < 1.0 {
            let px = ((p0x + p1x + p2x) / 3.0) as i64;
            let py = ((p0y + p1y + p2y) / 3.0) as i64;
            if px >= 0 && px < wi && py >= 0 && py < height as i64 {
                put((py * wi + px) as usize, (d0 + d1 + d2) / 3.0);
            }
            continue;
        }
        let inv = 1.0 / area;
        for py in y0..=y1 {
            let cy = py as f64 + 0.5;
            for px in x0..=x1 {
                let cx = px as f64 + 0.5;
                let w0 = ((p1x - cx) * (p2y - cy) - (p2x - cx) * (p1y - cy)) * inv;
                let w1 = ((p2x - cx) * (p0y - cy) - (p0x - cx) * (p2y - cy)) * inv;
                let w2 = 1.0 - w0 - w1;
                if w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6 {
                    continue;
                }
                put((py * wi + px) as usize, w0 * d0 + w1 * d1 + w2 * d2);
            }
        }
    }
    pic
}

pub fn resized(p: &Picture, width: u32, height: u32) -> Picture {
    let mut out = vec![0u8; (width * height * 3) as usize];
    let sx = p.width as f64 / width as f64;
    let sy = p.height as f64 / height as f64;
    for y in 0..height {
        let ya = (y as f64 * sy) as u32;
        let yb = (ya + 1).max(p.height.min(((y + 1) as f64 * sy).ceil() as u32));
        for x in 0..width {
            let xa = (x as f64 * sx) as u32;
            let xb = (xa + 1).max(p.width.min(((x + 1) as f64 * sx).ceil() as u32));
            let (mut r, mut g, mut b, mut n) = (0u32, 0u32, 0u32, 0u32);
            for yy in ya..yb {
                for xx in xa..xb {
                    let i = ((yy * p.width + xx) * 3) as usize;
                    r += p.pixels[i] as u32;
                    g += p.pixels[i + 1] as u32;
                    b += p.pixels[i + 2] as u32;
                    n += 1;
                }
            }
            let o = ((y * width + x) * 3) as usize;
            out[o] = (r / n) as u8;
            out[o + 1] = (g / n) as u8;
            out[o + 2] = (b / n) as u8;
        }
    }
    Picture { width, height, pixels: out }
}

fn fit(p: &Picture, width: u32, height: u32) -> Picture {
    let want = width as f64 / height as f64;
    let have = p.width as f64 / p.height as f64;
    if (want - have).abs() < 0.01 {
        return resized(p, width, height);
    }
    let (cw, ch) = if have > want { ((p.height as f64 * want).round() as u32, p.height) } else { (p.width, (p.width as f64 / want).round() as u32) };
    let x0 = (p.width - cw) / 2;
    let y0 = (p.height - ch) / 2;
    let mut rows = Vec::with_capacity((cw * ch * 3) as usize);
    for y in y0..y0 + ch {
        let s = ((y * p.width + x0) * 3) as usize;
        rows.extend_from_slice(&p.pixels[s..s + (cw * 3) as usize]);
    }
    resized(&Picture { width: cw, height: ch, pixels: rows }, width, height)
}

/// One picture per size: the biggest is drawn, the others are made from it.
pub fn pictures(triangles: &[Triangle], sizes: &[(u32, u32)]) -> Vec<Picture> {
    let &(bw, bh) = sizes.iter().max_by_key(|(w, h)| w * h).expect("sizes");
    let big = render(triangles, bw, bh);
    sizes.iter().map(|&(w, h)| if (w, h) == (bw, bh) { big.clone() } else { fit(&big, w, h) }).collect()
}

pub fn rgb565(r: u8, g: u8, b: u8) -> u16 {
    ((r as u16 >> 3) << 11) | ((g as u16 >> 2) << 5) | (b as u16 >> 3)
}

/// GOO: RGB565, big-endian, row by row.
pub fn encode_goo(p: &Picture) -> Vec<u8> {
    let mut out = Vec::with_capacity((p.width * p.height * 2) as usize);
    for px in p.pixels.chunks_exact(3) {
        out.extend_from_slice(&rgb565(px[0], px[1], px[2]).to_be_bytes());
    }
    out
}

const CTB_REPEAT: u16 = 0x20;
const CTB_MAX_RUN: u32 = 0xFFF;

/// CTB: run-length coded RGB565 with bit 0x20 as "a run follows", little-endian.
pub fn encode_ctb(p: &Picture) -> Vec<u8> {
    let mut out = Vec::new();
    let put = |out: &mut Vec<u8>, value: u16, count: u32| {
        if count <= 2 {
            let word = value & !CTB_REPEAT;
            for _ in 0..count {
                out.extend_from_slice(&word.to_le_bytes());
            }
        } else {
            out.extend_from_slice(&(value | CTB_REPEAT).to_le_bytes());
            out.extend_from_slice(&(((count - 1) | 0x3000) as u16).to_le_bytes());
        }
    };
    let mut current: i32 = -1;
    let mut count = 0u32;
    for px in p.pixels.chunks_exact(3) {
        let v = (rgb565(px[0], px[1], px[2]) & !CTB_REPEAT) as i32;
        if v == current && count < CTB_MAX_RUN {
            count += 1;
            continue;
        }
        if count > 0 {
            put(&mut out, current as u16, count);
        }
        current = v;
        count = 1;
    }
    if count > 0 {
        put(&mut out, current as u16, count);
    }
    out
}
