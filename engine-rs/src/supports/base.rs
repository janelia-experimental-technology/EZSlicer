//! The raft or skate: one pad under the supports that stand on the plate, and only there.
//!
//! The pad is the area within `bridge` mm of a post's foot, closed up (dilated, then eroded back
//! by the same amount less the margin), so posts close together share one solid pad and the gaps
//! between groups stay open.
//!
//! A raft is that pad, flat. A skate is a thin pad (bed_interface_thickness_mm) with a thicker rim
//! around its edge (skate_rim_height_mm high, skate_rim_width_mm wide at the top). The rim's outside
//! slopes in at raft_chamfer_angle_deg from the plate, from the plate up to the rim's top, so a
//! scraper slides under it; its inside is straight up. The rim sits outside the posts' feet (the
//! skate's pad reaches that much further), so the posts stand on the thin pad inside it.

use super::{Kind, Support};
use crate::config::{BedInterface, PrintConfig, SupportConfig};
use crate::layer::Layer;
use serde_json::{json, Value};

/// Pad grid cell, mm. Fine enough that the edge steps are hard to see.
const CELL_MM: f64 = 0.1;

#[derive(Clone, Debug)]
pub struct BasePlan {
    pub kind: BedInterface,
    /// the pad's thickness (a skate's: inside the rim), mm
    pub thickness: f64,
    /// a skate's rim: its height from the plate, mm (0: no rim)
    pub rim_height: f64,
    /// the rim's width at its top, mm
    rim_width: f64,
    /// how far the outside edge moves in per mm up (0: straight up, a raft)
    slope: f64,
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
        let skate = support.bed_interface == BedInterface::Skate;
        let thickness = support.bed_interface_thickness_mm;
        // the skate's outside slopes in at the chamfer angle (from the plate)
        let slope = if skate { 1.0 / support.raft_chamfer_angle_deg.to_radians().tan() } else { 0.0 };
        let rim_height = if skate && support.skate_rim_height_mm > thickness { support.skate_rim_height_mm } else { 0.0 };
        let rim_width = if rim_height > 0.0 { support.skate_rim_width_mm.max(0.0) } else { 0.0 };
        // a skate's pad reaches past the feet by the margin and then the rim (its slope and its top),
        // so the rim stands outside the posts
        let rim_run = if skate { rim_height.max(thickness) * slope + rim_width } else { 0.0 };
        let margin = support.raft_margin_mm.max(0.0) + rim_run;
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
            thickness,
            rim_height,
            rim_width,
            slope,
            origin: (x0, y0),
            w,
            h,
            inside,
        })
    }

    /// The top of the base: the rim's top on a skate with a rim, else the pad's.
    pub fn top(&self) -> f64 {
        self.thickness.max(self.rim_height)
    }

    /// What is solid at height z, as distances in from the pad's edge: more than the first, and at
    /// most the second (None: nothing at this height). The outside slopes in going up; above the
    /// pad only the rim is left, whose inside is straight up.
    fn band_at(&self, z: f64) -> Option<(f32, f32)> {
        if z > self.top() || z < 0.0 {
            return None;
        }
        let outer = (self.slope * z) as f32;
        let inner = if z > self.thickness { (self.slope * self.rim_height + self.rim_width) as f32 } else { f32::INFINITY };
        (inner > outer).then_some((outer, inner))
    }

    pub fn stamp(&self, layer: &mut Layer, cfg: &PrintConfig, z: f64) {
        let Some((outer, inner)) = self.band_at(z) else { return };
        let solid = |d: f32| d > outer && d <= inner;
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
                    if solid(line[x]) {
                        let s = x;
                        while x < self.w && solid(line[x]) {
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

    /// The cells where `solid` holds, as row strips (0.5 mm rows), in mm: [x0, y0, x1, y1].
    fn strips(&self, solid: impl Fn(f32) -> bool) -> Vec<[f64; 4]> {
        let step = 5; // cells per strip row
        let mut rects = Vec::new();
        for cy in (0..self.h).step_by(step) {
            let line = &self.inside[cy * self.w..(cy + 1) * self.w];
            let mut x = 0;
            while x < self.w {
                if solid(line[x]) {
                    let s = x;
                    while x < self.w && solid(line[x]) {
                        x += 1;
                    }
                    rects.push([
                        round3(self.origin.0 + s as f64 * CELL_MM),
                        round3(self.origin.1 + cy as f64 * CELL_MM),
                        round3(self.origin.0 + x as f64 * CELL_MM),
                        round3(self.origin.1 + ((cy + step).min(self.h)) as f64 * CELL_MM),
                    ]);
                } else {
                    x += 1;
                }
            }
        }
        rects
    }

    /// For the 3D view: the pad as row strips (`rects`, `thickness` high) and its outline box, and
    /// the whole base as slabs (`tiers`: z0, z1 and their strips), the skate's rim and slope included.
    pub fn json(&self, margin: f64) -> Value {
        let rects = self.strips(|d| d > 0.0);
        let (mut bx0, mut by0, mut bx1, mut by1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        for r in &rects {
            bx0 = bx0.min(r[0]);
            by0 = by0.min(r[1]);
            bx1 = bx1.max(r[2]);
            by1 = by1.max(r[3]);
        }
        // the slabs: the pad in two (its slope shows as a step), then the rim in a few
        let mut cuts = vec![0.0, self.thickness * 0.5, self.thickness];
        if self.rim_height > self.thickness {
            let n = 4;
            for k in 1..=n {
                cuts.push(self.thickness + (self.rim_height - self.thickness) * k as f64 / n as f64);
            }
        }
        if self.slope <= 0.0 {
            cuts = vec![0.0, self.thickness];
        }
        let mut tiers = Vec::new();
        for w in cuts.windows(2) {
            let (z0, z1) = (w[0], w[1]);
            let Some((outer, inner)) = self.band_at((z0 + z1) * 0.5) else { continue };
            let strips = self.strips(|d| d > outer && d <= inner);
            if !strips.is_empty() {
                tiers.push(json!({ "z0": round3(z0), "z1": round3(z1), "rects": strips }));
            }
        }
        json!({
            "type": self.kind.as_str(), "x0": bx0, "y0": by0, "x1": bx1, "y1": by1,
            "offset": margin, "thickness": self.thickness, "chamfer": round3(self.slope * self.top()),
            "rimHeight": self.rim_height, "rimWidth": self.rim_width, "height": self.top(),
            "rects": rects, "tiers": tiers,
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
        // each group: the feet, the margin and the skate's rim (about 3.6 mm past the feet's centres):
        // about (3 + 2*3.6)^2 = 104 mm^2 with rounded corners; nothing in the 30 mm gap
        assert!(area > 120.0 && area < 230.0, "area {area}");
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
        let support = SupportConfig { bed_interface: BedInterface::Skate, skate_rim_height_mm: 0.0, bed_interface_thickness_mm: 0.4, ..Default::default() };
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

    fn layer_at(base: &BasePlan, cfg: &PrintConfig, z: f64) -> Layer {
        let mut l = Layer::new(cfg.resolution_x, cfg.resolution_y);
        base.stamp(&mut l, cfg, z);
        l.normalize();
        l
    }

    fn on(l: &Layer, cfg: &PrintConfig, x: f64, y: f64) -> bool {
        let row = ((y / cfg.pixel_size_y_mm()) - 0.5).round() as usize;
        let px = (x / cfg.pixel_size_x_mm()) as u32;
        l.row(row).iter().any(|&(a, b)| a <= px && px < b)
    }

    #[test]
    fn skate_is_a_thin_pad_with_a_thick_sloped_rim() {
        let cfg = PrintConfig::default();
        let support = SupportConfig {
            bed_interface: BedInterface::Skate, support_spacing_mm: 3.0, bed_interface_thickness_mm: 0.3,
            skate_rim_height_mm: 1.5, skate_rim_width_mm: 1.0, raft_chamfer_angle_deg: 45.0, raft_margin_mm: 0.6, ..Default::default()
        };
        // a 4 x 4 grid of posts, 3 mm apart, from (20, 20) to (29, 29)
        let mut s = Vec::new();
        for i in 0..4 {
            for j in 0..4 {
                s.push(post(20.0 + 3.0 * i as f64, 20.0 + 3.0 * j as f64));
            }
        }
        let base = BasePlan::for_supports(&s, &cfg, &support).unwrap();
        assert!((base.top() - 1.5).abs() < 1e-9);
        // the pad: under the middle of the posts at the bottom, gone above its thickness
        let low = layer_at(&base, &cfg, 0.1);
        let mid = layer_at(&base, &cfg, 0.9);
        assert!(on(&low, &cfg, 24.5, 24.5), "the pad is under the posts");
        assert!(!on(&mid, &cfg, 24.5, 24.5), "the middle is only the thin pad");
        // the rim: outside the feet (foot edge at 29.5; the rim from about 30.1 out to 32.6)
        assert!(on(&mid, &cfg, 31.0, 24.5), "the rim stands above the pad");
        assert!(!on(&mid, &cfg, 29.0, 24.5), "the rim is outside the posts' feet");
        // the outside slopes in: the bottom reaches further out than the rim's top
        let top = layer_at(&base, &cfg, 1.45);
        let edge = |l: &Layer| (0..400).map(|k| 29.0 + k as f64 * 0.02).filter(|&x| on(l, &cfg, x, 24.5)).fold(0.0, f64::max);
        let (e_low, e_top) = (edge(&low), edge(&top));
        assert!(e_low - e_top > 1.0 && e_low - e_top < 1.8, "outside edge moves in {:.2} mm over the rim (45 deg)", e_low - e_top);
        assert!(top.count_on() > 0 && top.count_on() < mid.count_on());
        assert_eq!(layer_at(&base, &cfg, 1.6).count_on(), 0);
        // the 3D view's slabs reach the rim's top
        let j = base.json(0.6);
        let tiers = j["tiers"].as_array().unwrap();
        assert!(tiers.len() >= 4);
        assert!((tiers.last().unwrap()["z1"].as_f64().unwrap() - 1.5).abs() < 1e-6);
        assert_eq!(j["rimHeight"].as_f64().unwrap(), 1.5);
    }

    #[test]
    fn raft_stays_flat() {
        let cfg = PrintConfig::default();
        let support = SupportConfig { bed_interface: BedInterface::Raft, bed_interface_thickness_mm: 0.4, ..Default::default() };
        let base = BasePlan::for_supports(&[post(20.0, 20.0)], &cfg, &support).unwrap();
        assert_eq!(layer_at(&base, &cfg, 0.025).count_on(), layer_at(&base, &cfg, 0.375).count_on());
        assert_eq!(layer_at(&base, &cfg, 0.5).count_on(), 0);
        assert_eq!(base.json(0.6)["tiers"].as_array().unwrap().len(), 1);
    }
}
