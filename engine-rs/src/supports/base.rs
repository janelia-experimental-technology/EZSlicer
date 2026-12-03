//! The raft or skate: one pad under the supports that stand on the plate, and only there.
//!
//! The pad is the area within `bridge` mm of a post's foot, closed up (dilated, then eroded back
//! by the same amount less the margin), so posts close together share one solid pad and the gaps
//! between groups stay open. A skate's edge is chamfered: it slopes in over the pad's thickness,
//! which is what lets a scraper get under it.

use super::{Kind, Support};
use crate::config::{BedInterface, PrintConfig, SupportConfig};
use crate::layer::Layer;
use serde_json::{json, Value};

/// Pad grid cell, mm. Fine enough that the edge steps are hard to see.
const CELL_MM: f64 = 0.1;

#[derive(Clone, Debug)]
pub struct BasePlan {
    pub kind: BedInterface,
    pub thickness: f64,
    chamfer: f64,
    origin: (f64, f64),
    w: usize,
    h: usize,
    /// distance from each cell to the pad's edge, mm (0 = outside)
    inside: Vec<f32>,
}

impl BasePlan {
    /// The pad for these supports, or None (feet, no base, or nothing on the plate).
    pub fn for_supports(supports: &[Support], cfg: &PrintConfig, support: &SupportConfig) -> Option<BasePlan> {
        if !support.bed_interface.is_base() {
            return None;
        }
        let feet: Vec<[f64; 3]> = supports.iter().filter(|s| s.kind == Kind::Bed).map(|s| [s.base[0], s.base[1], s.base_radius]).collect();
        if feet.is_empty() {
            return None;
        }
        let margin = support.raft_margin_mm.max(0.0);
        // posts closer than this share a pad (a little over the spacing, so a regular grid joins)
        let bridge = (support.support_spacing_mm * 0.75).clamp(1.5, 6.0);
        let reach = bridge + margin + feet.iter().map(|f| f[2]).fold(0.0, f64::max);
        let x0 = feet.iter().map(|f| f[0]).fold(f64::INFINITY, f64::min) - reach - 1.0;
        let y0 = feet.iter().map(|f| f[1]).fold(f64::INFINITY, f64::min) - reach - 1.0;
        let x1 = feet.iter().map(|f| f[0]).fold(f64::NEG_INFINITY, f64::max) + reach + 1.0;
        let y1 = feet.iter().map(|f| f[1]).fold(f64::NEG_INFINITY, f64::max) + reach + 1.0;
        let w = ((x1 - x0) / CELL_MM).ceil() as usize + 1;
        let h = ((y1 - y0) / CELL_MM).ceil() as usize + 1;
        // 1. distance to the nearest foot's edge (cells within bridge + margin of a foot are "near")
        let mut near = vec![f32::INFINITY; w * h];
        for f in &feet {
            let r = bridge + margin + f[2];
            let (cx, cy) = ((f[0] - x0) / CELL_MM, (f[1] - y0) / CELL_MM);
            let rc = r / CELL_MM;
            let (ya, yb) = (((cy - rc).floor().max(0.0)) as usize, ((cy + rc).ceil() as usize).min(h - 1));
            let (xa, xb) = (((cx - rc).floor().max(0.0)) as usize, ((cx + rc).ceil() as usize).min(w - 1));
            for y in ya..=yb {
                for x in xa..=xb {
                    let d = (((x as f64 + 0.5 - cx).powi(2) + (y as f64 + 0.5 - cy).powi(2)).sqrt() * CELL_MM - f[2]).max(0.0) as f32;
                    let i = y * w + x;
                    if d < near[i] {
                        near[i] = d;
                    }
                }
            }
        }
        // dilated: within bridge + margin of a foot
        let grown: Vec<bool> = near.iter().map(|&d| d <= (bridge + margin) as f32).collect();
        // 2. closing: erode the grown area back by `bridge`, so what's left is each foot plus the
        //    margin, joined wherever feet were close enough for their grown areas to merge
        let to_edge = distance_to_outside(&grown, w, h);
        let keep = bridge as f32;
        let inside: Vec<f32> = to_edge.iter().map(|&d| if d > keep { d - keep } else { 0.0 }).collect();
        if inside.iter().all(|&d| d <= 0.0) {
            return None;
        }
        let _ = cfg;
        Some(BasePlan {
            kind: support.bed_interface,
            thickness: support.bed_interface_thickness_mm,
            chamfer: if support.bed_interface == BedInterface::Skate { support.raft_chamfer_width_mm.max(0.0) } else { 0.0 },
            origin: (x0, y0),
            w,
            h,
            inside,
        })
    }

    /// How far in from the pad's edge layer z starts (the skate's slope).
    fn inset_at(&self, z: f64) -> f32 {
        if self.chamfer <= 0.0 || self.thickness <= 0.0 {
            return 0.0;
        }
        (self.chamfer * (z / self.thickness).clamp(0.0, 1.0)) as f32
    }

    pub fn stamp(&self, layer: &mut Layer, cfg: &PrintConfig, z: f64) {
        if z > self.thickness {
            return;
        }
        let inset = self.inset_at(z);
        let (px, py) = (cfg.pixel_size_x_mm(), cfg.pixel_size_y_mm());
        let row_y0 = ((self.origin.1 / py) - 0.5).floor().max(0.0) as i64;
        let row_y1 = (((self.origin.1 + self.h as f64 * CELL_MM) / py - 0.5).ceil() as i64).min(layer.height as i64 - 1);
        let mut last_cell_row = usize::MAX;
        let mut spans: Vec<(f64, f64)> = Vec::new();
        for row in row_y0..=row_y1 {
            let ymm = (row as f64 + 0.5) * py;
            let cy = ((ymm - self.origin.1) / CELL_MM).floor();
            if cy < 0.0 || cy as usize >= self.h {
                continue;
            }
            let cy = cy as usize;
            if cy != last_cell_row {
                last_cell_row = cy;
                spans.clear();
                let line = &self.inside[cy * self.w..(cy + 1) * self.w];
                let mut x = 0;
                while x < self.w {
                    if line[x] > inset {
                        let s = x;
                        while x < self.w && line[x] > inset {
                            x += 1;
                        }
                        spans.push((self.origin.0 + s as f64 * CELL_MM, self.origin.0 + x as f64 * CELL_MM));
                    } else {
                        x += 1;
                    }
                }
            }
            for &(a, b) in &spans {
                let x0 = (a / px - 0.5).ceil() as i64;
                let x1 = (b / px - 0.5).floor() as i64;
                layer.set_span(row, x0, x1);
            }
        }
    }

    /// For the 3D view: the pad as row strips (0.5 mm rows), and its outline box.
    pub fn json(&self, margin: f64) -> Value {
        let step = 5; // cells per strip row
        let mut rects = Vec::new();
        let (mut bx0, mut by0, mut bx1, mut by1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        for cy in (0..self.h).step_by(step) {
            let line = &self.inside[cy * self.w..(cy + 1) * self.w];
            let mut x = 0;
            while x < self.w {
                if line[x] > 0.0 {
                    let s = x;
                    while x < self.w && line[x] > 0.0 {
                        x += 1;
                    }
                    let r = [
                        round3(self.origin.0 + s as f64 * CELL_MM),
                        round3(self.origin.1 + cy as f64 * CELL_MM),
                        round3(self.origin.0 + x as f64 * CELL_MM),
                        round3(self.origin.1 + ((cy + step).min(self.h)) as f64 * CELL_MM),
                    ];
                    bx0 = bx0.min(r[0]);
                    by0 = by0.min(r[1]);
                    bx1 = bx1.max(r[2]);
                    by1 = by1.max(r[3]);
                    rects.push(r);
                } else {
                    x += 1;
                }
            }
        }
        json!({
            "type": self.kind.as_str(), "x0": bx0, "y0": by0, "x1": bx1, "y1": by1,
            "offset": margin, "thickness": self.thickness, "chamfer": self.chamfer, "rects": rects,
        })
    }

    /// Cells of pad (tests).
    pub fn area_mm2(&self) -> f64 {
        self.inside.iter().filter(|&&d| d > 0.0).count() as f64 * CELL_MM * CELL_MM
    }
}

fn round3(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0
}

/// For each cell inside, the distance (mm) to the nearest cell outside: an exact Euclidean
/// distance transform (Felzenszwalb & Huttenlocher, two 1-D passes).
fn distance_to_outside(inside: &[bool], w: usize, h: usize) -> Vec<f32> {
    const INF: f64 = 1e20;
    let mut g = vec![0f64; w * h];
    for i in 0..w * h {
        g[i] = if inside[i] { INF } else { 0.0 };
    }
    let mut f = vec![0f64; w.max(h)];
    let mut d = vec![0f64; w.max(h)];
    let mut v = vec![0usize; w.max(h)];
    let mut z = vec![0f64; w.max(h) + 1];
    // columns, then rows (squared distances in cells)
    for x in 0..w {
        for y in 0..h {
            f[y] = g[y * w + x];
        }
        edt_1d(&f[..h], &mut d[..h], &mut v, &mut z);
        for y in 0..h {
            g[y * w + x] = d[y];
        }
    }
    for y in 0..h {
        f[..w].copy_from_slice(&g[y * w..(y + 1) * w]);
        edt_1d(&f[..w], &mut d[..w], &mut v, &mut z);
        g[y * w..(y + 1) * w].copy_from_slice(&d[..w]);
    }
    g.iter().map(|&s| (s.sqrt() * CELL_MM) as f32).collect()
}

fn edt_1d(f: &[f64], d: &mut [f64], v: &mut [usize], z: &mut [f64]) {
    let n = f.len();
    let mut k = 0usize;
    v[0] = 0;
    z[0] = f64::NEG_INFINITY;
    z[1] = f64::INFINITY;
    for q in 1..n {
        loop {
            let p = v[k];
            let s = ((f[q] + (q * q) as f64) - (f[p] + (p * p) as f64)) / (2.0 * q as f64 - 2.0 * p as f64);
            if s <= z[k] {
                if k == 0 {
                    v[0] = q;
                    z[0] = f64::NEG_INFINITY;
                    z[1] = f64::INFINITY;
                    break;
                }
                k -= 1;
                continue;
            }
            k += 1;
            v[k] = q;
            z[k] = s;
            z[k + 1] = f64::INFINITY;
            break;
        }
    }
    k = 0;
    for q in 0..n {
        while z[k + 1] < q as f64 {
            k += 1;
        }
        let p = v[k];
        d[q] = (q as f64 - p as f64).powi(2) + f[p];
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::TipType;

    fn post(x: f64, y: f64) -> Support {
        Support { tip: [x, y, 10.0], joint: [x, y, 9.0], base: [x, y, 0.0], tip_radius: 0.2, joint_radius: 0.3, base_radius: 0.5, kind: Kind::Bed, role: "test", load: 1, tip_type: TipType::Cone, normal: [0.0, 0.0, -1.0] }
    }

    #[test]
    fn pad_covers_the_feet_not_the_space_between_far_groups() {
        let cfg = PrintConfig::default();
        let support = SupportConfig { bed_interface: BedInterface::Skate, support_spacing_mm: 3.0, ..Default::default() };
        // two groups of 4 posts 30 mm apart
        let mut s = Vec::new();
        for gx in [10.0, 40.0] {
            for (dx, dy) in [(0.0, 0.0), (3.0, 0.0), (0.0, 3.0), (3.0, 3.0)] {
                s.push(post(gx + dx, 20.0 + dy));
            }
        }
        let base = BasePlan::for_supports(&s, &cfg, &support).unwrap();
        let area = base.area_mm2();
        // each group: about (3 + 2*1.1)^2 = 27 mm^2 with rounded corners; nothing in the 30 mm gap
        assert!(area > 30.0 && area < 70.0, "area {area}");
        let mut l = Layer::new(cfg.resolution_x, cfg.resolution_y);
        base.stamp(&mut l, &cfg, 0.025);
        l.normalize();
        let gap_x = 25.0;
        let row = ((21.5 / cfg.pixel_size_y_mm()) - 0.5) as usize;
        let gx = (gap_x / cfg.pixel_size_x_mm()) as u32;
        assert!(!l.row(row).iter().any(|&(a, b)| a <= gx && gx < b), "the gap between groups stays open");
    }

    #[test]
    fn skate_edge_slopes_in() {
        let cfg = PrintConfig::default();
        let support = SupportConfig { bed_interface: BedInterface::Skate, raft_chamfer_width_mm: 0.4, bed_interface_thickness_mm: 0.4, ..Default::default() };
        let base = BasePlan::for_supports(&[post(20.0, 20.0)], &cfg, &support).unwrap();
        let area_at = |z: f64| {
            let mut l = Layer::new(cfg.resolution_x, cfg.resolution_y);
            base.stamp(&mut l, &cfg, z);
            l.normalize();
            l.count_on()
        };
        assert!(area_at(0.35) < area_at(0.025));
        assert_eq!(area_at(0.5), 0);
    }
}
