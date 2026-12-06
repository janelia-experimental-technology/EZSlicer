//! The raft or skate: one pad under the supports that stand on the plate, and only there.
//!
//! The pad is the area within `bridge` mm of a post's foot, closed up (dilated, then eroded back
//! by the same amount less the margin), so posts close together share one solid pad and the gaps
//! between groups stay open. Its shape is kept as a signed distance to its outline (positive
//! inside), on a 0.1 mm grid, read between grid points by interpolation, so its edge is smooth.
//!
//! A raft is that pad, flat, `bed_interface_thickness_mm` thick.
//!
//! A skate is a thin pad (`bed_interface_thickness_mm`) with a thicker rim round its edge
//! (`skate_rim_height_mm` high). Seen from the side it is a tray that gets wider going up: its
//! outside leans OUT at `raft_chamfer_angle_deg` from the plate, so the top of the rim is a lip
//! that overhangs the plate, and a scraper pushed under the lip pries it off. The outline is the
//! lip (the widest part, at the top); on the plate it stands `rim height / tan(angle)` further in.
//! The rim is `skate_rim_width_mm` wide at its top, and its inside slopes down at 45° to the pad,
//! so nothing inside overhangs. The rim stands outside the posts' feet.
//!
//!   lip  ______            ______  lip
//!        \     \__________/     /
//!         \____________________/       <- on the plate
//!

use super::{Kind, Support};
use crate::config::{BedInterface, PrintConfig, SupportConfig};
use crate::layer::Layer;
use serde_json::{json, Value};

/// Pad grid cell, mm.
const CELL_MM: f64 = 0.1;
/// The logo's planes keep this far from the rim's inside slope and from every foot, mm.
const LOGO_CLEAR_MM: f64 = 0.3;
/// The 3D view's grid: at least this fine, mm, and at most this many points.
const VIEW_CELL_MM: f64 = 0.2;
const VIEW_MAX_POINTS: usize = 1_500_000;
/// The view's distances: 16-bit, in these steps from -FIELD_BIAS mm.
const FIELD_STEP_MM: f64 = 0.005;
const FIELD_BIAS_MM: f64 = 2.0;

#[derive(Clone, Debug)]
pub struct BasePlan {
    pub kind: BedInterface,
    /// the pad's thickness (a skate's: inside the rim), mm
    pub thickness: f64,
    /// a skate's rim: its height from the plate, mm (0: no rim)
    pub rim_height: f64,
    /// the rim's width at its top, from the lip in, mm
    rim_width: f64,
    /// how far the lip reaches out per mm up (0: straight up, a raft)
    slope: f64,
    origin: (f64, f64),
    w: usize,
    h: usize,
    /// signed distance from each cell's middle to the outline, mm (inside > 0)
    dist: Vec<f32>,
    /// the parts' names on the rim's top (label.rs): strokes in mm, their radius, how high they stand
    label: Vec<Vec<[f64; 2]>>,
    label_r: f64,
    label_depth: f64,
    /// the jET logo's planes on the floor inside the rim (logo.rs): polygons in mm, and the height
    /// of their top (they stand on the pad, from `thickness` up)
    logo: Vec<Vec<[f64; 2]>>,
    logo_top: f64,
    /// per cell: may a plane cover it (false in the clear ring round each foot)
    logo_ok: Vec<bool>,
    logo_clear: Vec<[f64; 3]>,
}

impl BasePlan {
    /// The pad for these supports, or None (feet, no base, or nothing on the plate).
    pub fn for_supports(supports: &[Support], cfg: &PrintConfig, support: &SupportConfig) -> Option<BasePlan> {
        Self::for_supports_avoiding(supports, cfg, support, &[])
    }

    /// The same, kept out of `keep_out` (rectangles [x0, y0, x1, y1] mm): the footprints of parts that
    /// stand straight on the plate, with no supports, next to parts that have them.
    pub fn for_supports_avoiding(supports: &[Support], cfg: &PrintConfig, support: &SupportConfig, keep_out: &[[f64; 4]]) -> Option<BasePlan> {
        if !support.bed_interface.is_base() {
            return None;
        }
        let feet: Vec<[f64; 3]> = supports.iter().filter(|s| s.kind == Kind::Bed).map(|s| [s.base[0], s.base[1], s.base_radius]).collect();
        if feet.is_empty() {
            return None;
        }
        let skate = support.bed_interface == BedInterface::Skate;
        let thickness = support.bed_interface_thickness_mm;
        let slope = if skate { 1.0 / support.raft_chamfer_angle_deg.to_radians().tan() } else { 0.0 };
        let rim_height = if skate && support.skate_rim_height_mm > thickness { support.skate_rim_height_mm } else { 0.0 };
        let rim_width = if rim_height > 0.0 { support.skate_rim_width_mm.max(0.0) } else { 0.0 };
        // a skate's outline (its lip) reaches past the feet by the margin and the rim (its top width
        // and its inside slope), so the posts stand on the thin pad inside the rim
        let rim_run = if rim_height > 0.0 { rim_width + (rim_height - thickness) } else { 0.0 };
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
        // 2. closing: the grown area eroded back by `bridge`. Its distance to the grown area's edge,
        //    less `bridge`, is a signed distance to what's left: each foot plus the margin, joined
        //    wherever feet were close enough for their grown areas to merge. (Half a cell is added
        //    because the transform counts to the nearest outside cell's middle, not its edge.)
        let to_edge = distance_to_outside(&grown, w, h);
        let keep = bridge as f32;
        let half = (CELL_MM * 0.5) as f32;
        let dist: Vec<f32> = to_edge.iter().map(|&d| if d > 0.0 { d - half - keep } else { -keep }).collect();
        let mut dist = dist;
        if !keep_out.is_empty() {
            for (k, d) in dist.iter_mut().enumerate() {
                let (cx, cy) = (x0 + ((k % w) as f64 + 0.5) * CELL_MM, y0 + ((k / w) as f64 + 0.5) * CELL_MM);
                if keep_out.iter().any(|r| cx >= r[0] && cx <= r[2] && cy >= r[1] && cy <= r[3]) {
                    *d = d.min(-1.0);
                }
            }
        }
        if dist.iter().all(|&d| d <= 0.0) {
            return None;
        }
        let mut plan = BasePlan { kind: support.bed_interface, thickness, rim_height, rim_width, slope, origin: (x0, y0), w, h, dist, label: Vec::new(), label_r: 0.0, label_depth: 0.0, logo: Vec::new(), logo_top: 0.0, logo_ok: Vec::new(), logo_clear: Vec::new() };
        if rim_height > 0.0 && rim_width > 0.0 && support.skate_label_enabled && !support.skate_labels.is_empty() {
            plan.add_labels(&support.skate_labels, support.skate_label_depth_mm);
        }
        if skate && support.skate_logo_enabled && support.skate_logo_layers > 0 {
            plan.add_logo(&feet, support.skate_logo_size_mm, thickness + support.skate_logo_layers as f64 * cfg.layer_height_mm);
        }
        Some(plan)
    }

    /// The names along the middle of each skate's rim top. Each name goes on the skate under its
    /// part's middle (else the nearest one); a skate with several parts lists them all.
    fn add_labels(&mut self, labels: &[(String, f64, f64)], depth: f64) {
        use super::label;
        let mid = (self.rim_width * 0.5) as f32;
        // the outer edges only (counter-clockwise; a hole's edge runs the other way), biggest first
        let mut loops: Vec<Vec<[f64; 2]>> = label::contours(&self.dist, self.w, self.h, self.origin, CELL_MM, mid).into_iter().filter(|l| label::area(l) > 0.0).collect();
        loops.sort_by(|a, b| label::area(b).total_cmp(&label::area(a)));
        if loops.is_empty() {
            return;
        }
        let mut names: Vec<Vec<String>> = vec![Vec::new(); loops.len()];
        for (name, x, y) in labels {
            let text = label::clean(name);
            if text.is_empty() {
                continue;
            }
            let k = if x.is_nan() {
                0
            } else {
                loops.iter().position(|l| label::contains(l, [*x, *y])).unwrap_or_else(|| {
                    // the nearest skate, by its closest point
                    let far = |l: &Vec<[f64; 2]>| l.iter().map(|p| (p[0] - x).hypot(p[1] - y)).fold(f64::INFINITY, f64::min);
                    (0..loops.len()).min_by(|&a, &b| far(&loops[a]).total_cmp(&far(&loops[b]))).unwrap_or(0)
                })
            };
            if !names[k].contains(&text) {
                names[k].push(text);
            }
        }
        let height = (self.rim_width * 0.8).max(0.5);
        for (l, n) in loops.iter().zip(&names) {
            if n.is_empty() {
                continue;
            }
            let Some(path) = label::Path::new(l, 0.05) else { continue };
            let (strokes, r) = label::lay_out(&n.join(" / "), &path, height, 0.5);
            self.label.extend(strokes);
            self.label_r = r;
        }
        self.label_depth = if self.label.is_empty() { 0.0 } else { depth.max(0.05) };
    }

    /// The jET logo's planes in a staggered pattern on the floor (on the plate's own grid, so the
    /// pattern lines up from plate to plate). A plane is kept when it lies on the floor whole, clear
    /// of the rim's inside slope; around each foot the pattern leaves a clear ring (logo_ok).
    fn add_logo(&mut self, feet: &[[f64; 3]], size: f64, top: f64) {
        use super::logo;
        // the floor is where the rim's inside slope has come down to the pad
        let floor = (if self.rim_height > 0.0 { self.rim_width + (self.rim_height - self.thickness) } else { 0.0 } + LOGO_CLEAR_MM) as f32;
        let (pitch_x, pitch_y) = (size * 1.4, size * 0.9);
        let (x0, y0) = self.origin;
        let (x1, y1) = (x0 + self.w as f64 * CELL_MM, y0 + self.h as f64 * CELL_MM);
        let mut row = (y0 / pitch_y).floor() as i64;
        while row as f64 * pitch_y <= y1 {
            let cy = row as f64 * pitch_y;
            let shift = if row.rem_euclid(2) == 1 { pitch_x * 0.5 } else { 0.0 };
            let mut col = ((x0 - shift) / pitch_x).floor() as i64;
            while col as f64 * pitch_x + shift <= x1 {
                let cx = col as f64 * pitch_x + shift;
                col += 1;
                if self.dist_at(cx, cy) < floor {
                    continue;
                }
                let polys = logo::plane_at(cx, cy, size);
                if polys.iter().all(|p| logo::edge_points(p, 0.2).iter().all(|q| self.dist_at(q[0], q[1]) >= floor)) {
                    self.logo.extend(polys);
                }
            }
            row += 1;
        }
        if self.logo.is_empty() {
            return;
        }
        // the cells the planes may cover: all but a ring round each foot
        let mut ok = vec![true; self.w * self.h];
        for f in feet {
            let r = f[2] + LOGO_CLEAR_MM;
            let (cx, cy) = ((f[0] - x0) / CELL_MM, (f[1] - y0) / CELL_MM);
            let rc = r / CELL_MM + 1.0;
            let (ya, yb) = (((cy - rc).floor().max(0.0)) as usize, ((cy + rc).ceil() as usize).min(self.h - 1));
            let (xa, xb) = (((cx - rc).floor().max(0.0)) as usize, ((cx + rc).ceil() as usize).min(self.w - 1));
            for y in ya..=yb {
                for x in xa..=xb {
                    if ((x as f64 + 0.5 - cx).powi(2) + (y as f64 + 0.5 - cy).powi(2)).sqrt() * CELL_MM <= r {
                        ok[y * self.w + x] = false;
                    }
                }
            }
        }
        self.logo_ok = ok;
        self.logo_clear = feet.iter().map(|f| [f[0], f[1], f[2] + LOGO_CLEAR_MM]).collect();
        self.logo_top = top;
    }

    /// May a plane cover the point (x, y) mm (not in a foot's clear ring)?
    fn logo_ok_at(&self, x: f64, y: f64) -> bool {
        let gx = ((x - self.origin.0) / CELL_MM).floor();
        let gy = ((y - self.origin.1) / CELL_MM).floor();
        if gx < 0.0 || gy < 0.0 || gx >= self.w as f64 || gy >= self.h as f64 {
            return false;
        }
        self.logo_ok[gy as usize * self.w + gx as usize]
    }

    /// How many planes are on the floor (tests).
    pub fn logo_count(&self) -> usize {
        self.logo.len() / super::logo::PLANE.len()
    }

    /// The top of the base: the rim's top on a skate with a rim, else the pad's.
    pub fn top(&self) -> f64 {
        self.thickness.max(self.rim_height)
    }

    /// The signed distance (mm) at a point, read between the grid's points.
    fn dist_at(&self, x: f64, y: f64) -> f32 {
        let gx = (x - self.origin.0) / CELL_MM - 0.5;
        let gy = (y - self.origin.1) / CELL_MM - 0.5;
        if gx < 0.0 || gy < 0.0 || gx >= (self.w - 1) as f64 || gy >= (self.h - 1) as f64 {
            return -1.0;
        }
        let (ix, iy) = (gx.floor() as usize, gy.floor() as usize);
        let (fx, fy) = ((gx - ix as f64) as f32, (gy - iy as f64) as f32);
        let i = iy * self.w + ix;
        let (a, b, c, d) = (self.dist[i], self.dist[i + 1], self.dist[i + self.w], self.dist[i + self.w + 1]);
        let top = a + (b - a) * fx;
        let bottom = c + (d - c) * fx;
        top + (bottom - top) * fy
    }

    /// What is solid at height z, as distances in from the outline: at least the first, and at
    /// most the second (None: nothing at this height). The lip reaches out going up; above the
    /// pad only the rim is left, whose inside slopes down at 45° toward the middle.
    fn band_at(&self, z: f64) -> Option<(f32, f32)> {
        let top = self.top();
        if z > top || z < 0.0 {
            return None;
        }
        let outer = (self.slope * (top - z)) as f32;
        let inner = if self.rim_height > 0.0 && z > self.thickness { (self.rim_width + (top - z)) as f32 } else { f32::INFINITY };
        (inner > outer).then_some((outer.max(1e-4), inner))
    }

    pub fn stamp(&self, layer: &mut Layer, cfg: &PrintConfig, z: f64) {
        // the names, raised on the rim's top
        let top = self.top();
        if !self.label.is_empty() && z > top && z <= top + self.label_depth {
            let step = (self.label_r * 0.5).max(0.01);
            for line in &self.label {
                for w in line.windows(2) {
                    let (a, b) = (w[0], w[1]);
                    let n = ((b[0] - a[0]).hypot(b[1] - a[1]) / step).ceil().max(1.0) as usize;
                    for i in 0..=n {
                        let t = i as f64 / n as f64;
                        super::disk_mm(layer, cfg, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, self.label_r);
                    }
                }
                if line.len() == 1 {
                    super::disk_mm(layer, cfg, line[0][0], line[0][1], self.label_r);
                }
            }
            return;
        }
        // the logo's planes, standing on the floor
        if !self.logo.is_empty() && z > self.thickness && z <= self.logo_top {
            for p in &self.logo {
                fill_polygon(layer, cfg, p, |x, y| self.logo_ok_at(x, y));
            }
        }
        let Some((outer, inner)) = self.band_at(z) else { return };
        let solid = |d: f32| d >= outer && d <= inner;
        let (px, py) = (cfg.pixel_size_x_mm(), cfg.pixel_size_y_mm());
        let (bx0, by0) = self.origin;
        let (bx1, by1) = (bx0 + self.w as f64 * CELL_MM, by0 + self.h as f64 * CELL_MM);
        let row_y0 = ((by0 / py) - 0.5).floor().max(0.0) as i64;
        let row_y1 = (((by1 / py) - 0.5).ceil() as i64).min(layer.height as i64 - 1);
        let col_x0 = ((bx0 / px) - 0.5).floor().max(0.0) as i64;
        let col_x1 = (((bx1 / px) - 0.5).ceil() as i64).min(layer.width as i64 - 1);
        // every pixel's middle, read from the field: the edge is as smooth as the pixels allow
        for row in row_y0..=row_y1 {
            let ymm = (row as f64 + 0.5) * py;
            let mut start: Option<i64> = None;
            for col in col_x0..=col_x1 + 1 {
                let on = col <= col_x1 && solid(self.dist_at((col as f64 + 0.5) * px, ymm));
                match (on, start) {
                    (true, None) => start = Some(col),
                    (false, Some(s)) => {
                        layer.set_span(row, s, col - 1);
                        start = None;
                    }
                    _ => {}
                }
            }
        }
    }

    /// For the 3D view. `field` is the signed distance on a grid (`x0`, `y0`: the first point,
    /// `cell` apart, `w` by `h`, as little-endian u16 in base64: mm = value * step - bias), from which
    /// the view builds the base's smooth surface with `thickness`, `rimHeight`, `rimWidth` and
    /// `slope` (how far the lip reaches out per mm up). `rects`/`tiers`: the same as strips and
    /// slabs, for viewers that can't read the field.
    pub fn json(&self, margin: f64) -> Value {
        let rects = self.strips(|d| d > 0.0);
        let (mut bx0, mut by0, mut bx1, mut by1) = (f64::INFINITY, f64::INFINITY, f64::NEG_INFINITY, f64::NEG_INFINITY);
        for r in &rects {
            bx0 = bx0.min(r[0]);
            by0 = by0.min(r[1]);
            bx1 = bx1.max(r[2]);
            by1 = by1.max(r[3]);
        }
        let mut cuts = vec![0.0, self.thickness];
        if self.rim_height > self.thickness {
            for k in 1..=4 {
                cuts.push(self.thickness + (self.rim_height - self.thickness) * k as f64 / 4.0);
            }
        }
        let mut tiers = Vec::new();
        for w in cuts.windows(2) {
            let Some((outer, inner)) = self.band_at((w[0] + w[1]) * 0.5) else { continue };
            let strips = self.strips(|d| d >= outer && d <= inner);
            if !strips.is_empty() {
                tiers.push(json!({ "z0": round3(w[0]), "z1": round3(w[1]), "rects": strips }));
            }
        }
        json!({
            "type": self.kind.as_str(), "x0": bx0, "y0": by0, "x1": bx1, "y1": by1,
            "offset": margin, "thickness": self.thickness, "chamfer": round3(self.slope * self.top()),
            "rimHeight": self.rim_height, "rimWidth": self.rim_width, "height": self.top(), "slope": self.slope,
            "rects": rects, "tiers": tiers, "field": self.field_json(),
            "label": if self.label.is_empty() { Value::Null } else { json!({
                "strokes": self.label.iter().map(|l| l.iter().map(|p| [round3(p[0]), round3(p[1])]).collect::<Vec<_>>()).collect::<Vec<_>>(),
                "radius": round3(self.label_r), "z0": round3(self.top()), "z1": round3(self.top() + self.label_depth),
            }) },
            "logo": if self.logo.is_empty() { Value::Null } else { json!({
                "polygons": self.logo.iter().map(|l| l.iter().map(|p| [round3(p[0]), round3(p[1])]).collect::<Vec<_>>()).collect::<Vec<_>>(),
                "z0": round3(self.thickness), "z1": round3(self.logo_top),
                // round each foot the planes leave a clear ring (x, y, radius)
                "clear": self.logo_clear.iter().map(|c| [round3(c[0]), round3(c[1]), round3(c[2])]).collect::<Vec<_>>(),
            }) },
        })
    }

    /// The signed distance for the view, on a coarser grid (the edge stays smooth: the view
    /// interpolates too).
    fn field_json(&self) -> Value {
        let (ext_x, ext_y) = (self.w as f64 * CELL_MM, self.h as f64 * CELL_MM);
        let mut cell = VIEW_CELL_MM;
        while ((ext_x / cell) as usize + 1) * ((ext_y / cell) as usize + 1) > VIEW_MAX_POINTS {
            cell *= 1.25;
        }
        let (fw, fh) = ((ext_x / cell) as usize + 1, (ext_y / cell) as usize + 1);
        let (fx0, fy0) = (self.origin.0 + CELL_MM * 0.5, self.origin.1 + CELL_MM * 0.5);
        let mut bytes = Vec::with_capacity(fw * fh * 2);
        for j in 0..fh {
            for i in 0..fw {
                let d = self.dist_at(fx0 + i as f64 * cell, fy0 + j as f64 * cell) as f64;
                let q = ((d + FIELD_BIAS_MM) / FIELD_STEP_MM).round().clamp(0.0, 65535.0) as u16;
                bytes.extend_from_slice(&q.to_le_bytes());
            }
        }
        json!({
            "x0": round3(fx0), "y0": round3(fy0), "cell": round3(cell), "w": fw, "h": fh,
            "step": FIELD_STEP_MM, "bias": FIELD_BIAS_MM, "data": crate::printers::util::base64(&bytes),
        })
    }

    /// The cells where `solid` holds, as row strips (0.5 mm rows), in mm: [x0, y0, x1, y1].
    fn strips(&self, solid: impl Fn(f32) -> bool) -> Vec<[f64; 4]> {
        let step = 5; // cells per strip row
        let mut rects = Vec::new();
        for cy in (0..self.h).step_by(step) {
            let line = &self.dist[cy * self.w..(cy + 1) * self.w];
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

    /// Area of the outline, mm² (tests).
    pub fn area_mm2(&self) -> f64 {
        self.dist.iter().filter(|&&d| d > 0.0).count() as f64 * CELL_MM * CELL_MM
    }
}

/// Every pixel whose middle is inside the polygon (even-odd) and where `ok` holds, mm.
fn fill_polygon(layer: &mut Layer, cfg: &PrintConfig, poly: &[[f64; 2]], ok: impl Fn(f64, f64) -> bool) {
    let (px, py) = (cfg.pixel_size_x_mm(), cfg.pixel_size_y_mm());
    let (ya, yb) = poly.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(a, b), p| (a.min(p[1]), b.max(p[1])));
    let r0 = ((ya / py) - 0.5).ceil().max(0.0) as i64;
    let r1 = (((yb / py) - 0.5).floor() as i64).min(layer.height as i64 - 1);
    let n = poly.len();
    let mut xs: Vec<f64> = Vec::new();
    for row in r0..=r1 {
        let y = (row as f64 + 0.5) * py;
        xs.clear();
        for i in 0..n {
            let (a, b) = (poly[i], poly[(i + 1) % n]);
            if (a[1] > y) != (b[1] > y) {
                xs.push(a[0] + (y - a[1]) / (b[1] - a[1]) * (b[0] - a[0]));
            }
        }
        xs.sort_by(f64::total_cmp);
        for pair in xs.chunks(2) {
            if let [l, r] = pair {
                let c0 = ((l / px) - 0.5).ceil().max(0.0) as i64;
                let c1 = (((r / px) - 0.5).floor() as i64).min(layer.width as i64 - 1);
                let mut start: Option<i64> = None;
                for c in c0..=c1 + 1 {
                    let on = c <= c1 && ok((c as f64 + 0.5) * px, y);
                    match (on, start) {
                        (true, None) => start = Some(c),
                        (false, Some(s0)) => {
                            layer.set_span(row, s0, c - 1);
                            start = None;
                        }
                        _ => {}
                    }
                }
            }
        }
    }
}

fn round3(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0
}

/// For each cell inside, the distance (mm) to the nearest cell outside: an exact Euclidean
/// distance transform (Felzenszwalb & Huttenlocher, two 1-D passes).
pub(crate) fn distance_to_outside(inside: &[bool], w: usize, h: usize) -> Vec<f32> {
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
        Support { tip: [x, y, 10.0], joint: [x, y, 9.0], base: [x, y, 0.0], tip_radius: 0.2, joint_radius: 0.3, base_radius: 0.5, kind: Kind::Bed, role: "test", load: 1, tip_type: TipType::Cone, normal: [0.0, 0.0, -1.0], density: 0.0 }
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
    fn skate_without_a_rim_still_has_a_lip() {
        let cfg = PrintConfig::default();
        let support = SupportConfig { bed_interface: BedInterface::Skate, skate_rim_height_mm: 0.0, bed_interface_thickness_mm: 0.4, ..Default::default() };
        let base = BasePlan::for_supports(&[post(20.0, 20.0)], &cfg, &support).unwrap();
        let area_at = |z: f64| {
            let mut l = Layer::new(cfg.resolution_x, cfg.resolution_y);
            base.stamp(&mut l, &cfg, z);
            l.normalize();
            l.count_on()
        };
        // wider at the top than on the plate
        assert!(area_at(0.35) > area_at(0.025));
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
    fn skate_is_a_tray_whose_lip_overhangs_the_plate() {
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
        let low = layer_at(&base, &cfg, 0.1);
        let mid = layer_at(&base, &cfg, 0.9);
        let top = layer_at(&base, &cfg, 1.45);
        assert!(on(&low, &cfg, 24.5, 24.5), "the pad is under the posts");
        assert!(!on(&mid, &cfg, 24.5, 24.5), "the middle is only the thin pad");
        // the rim is outside the posts' feet (foot edge at 29.5)
        assert!(!on(&mid, &cfg, 29.6, 24.5), "the rim is outside the posts' feet");
        // the lip: the outside edge reaches OUT going up (45 deg: about 1.4 mm between z 0.1 and 1.45)
        let edge = |l: &Layer| (0..500).map(|k| 29.0 + k as f64 * 0.02).filter(|&x| on(l, &cfg, x, 24.5)).fold(0.0, f64::max);
        let (e_low, e_mid, e_top) = (edge(&low), edge(&mid), edge(&top));
        assert!(e_mid > e_low && e_top > e_mid, "the edge moves out going up: {e_low:.2} {e_mid:.2} {e_top:.2}");
        assert!(e_top - e_low > 1.1 && e_top - e_low < 1.7, "lip reaches out {:.2} mm (45 deg)", e_top - e_low);
        // the rim's top is about 1 mm wide, and wider lower down (its inside slopes toward the middle)
        let width = |l: &Layer| (0..500).map(|k| 29.0 + k as f64 * 0.02).filter(|&x| on(l, &cfg, x, 24.5)).count() as f64 * 0.02;
        assert!((width(&top) - 1.0).abs() < 0.25, "rim top {:.2} mm wide", width(&top));
        assert_eq!(layer_at(&base, &cfg, 1.6).count_on(), 0);
        // the view gets the field
        let j = base.json(0.6);
        let f = &j["field"];
        assert!(f["w"].as_u64().unwrap() > 10 && f["data"].as_str().unwrap().len() > 100);
        assert!(j["slope"].as_f64().unwrap() > 0.99 && j["slope"].as_f64().unwrap() < 1.01);
    }

    #[test]
    fn the_edge_is_smooth_not_stepped() {
        // one post: a round pad. Its edge on the first layer should follow a circle to within a pixel.
        let cfg = PrintConfig::default();
        let support = SupportConfig { bed_interface: BedInterface::Raft, bed_interface_thickness_mm: 0.4, raft_margin_mm: 2.0, ..Default::default() };
        let base = BasePlan::for_supports(&[post(20.0, 20.0)], &cfg, &support).unwrap();
        let l = layer_at(&base, &cfg, 0.025);
        let (px, py) = (cfg.pixel_size_x_mm(), cfg.pixel_size_y_mm());
        let mut radii = Vec::new();
        for row in 0..l.height as usize {
            for &(a, b) in l.row(row) {
                let y = (row as f64 + 0.5) * py - 20.0;
                for x in [a as f64 * px - 20.0, b as f64 * px - 20.0] {
                    radii.push((x * x + y * y).sqrt());
                }
            }
        }
        let (lo, hi) = radii.iter().fold((f64::INFINITY, 0.0f64), |(lo, hi), &r| (lo.min(r), hi.max(r)));
        assert!(hi - lo < 2.5 * px.max(py), "edge radius varies {lo:.3}..{hi:.3} mm");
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
    #[test]
    fn the_default_lip_leans_out_at_60_degrees() {
        assert_eq!(SupportConfig::default().raft_chamfer_angle_deg, 60.0);
        let cfg = PrintConfig::default();
        let support = SupportConfig { bed_interface: BedInterface::Skate, bed_interface_thickness_mm: 0.3, skate_rim_height_mm: 1.5, ..Default::default() };
        let base = BasePlan::for_supports(&[post(20.0, 20.0)], &cfg, &support).unwrap();
        let edge = |z: f64| {
            let l = layer_at(&base, &cfg, z);
            (0..600).map(|k| 20.0 + k as f64 * 0.02).filter(|&x| on(&l, &cfg, x, 20.0)).fold(0.0, f64::max)
        };
        // 1.35 mm up at 60 degrees: about 1.35 / tan(60) = 0.78 mm further out
        let out = edge(1.45) - edge(0.1);
        assert!(out > 0.6 && out < 0.95, "the lip reaches out {out:.2} mm");
    }

    #[test]
    fn the_part_name_stands_on_the_rim_top() {
        let cfg = PrintConfig::default();
        let support = SupportConfig {
            bed_interface: BedInterface::Skate, support_spacing_mm: 3.0, bed_interface_thickness_mm: 0.3, skate_rim_height_mm: 1.5,
            skate_rim_width_mm: 1.2, skate_labels: vec![("bracket.stl".into(), 24.5, 24.5)], ..Default::default()
        };
        let mut s = Vec::new();
        for i in 0..4 {
            for j in 0..4 {
                s.push(post(20.0 + 3.0 * i as f64, 20.0 + 3.0 * j as f64));
            }
        }
        let base = BasePlan::for_supports(&s, &cfg, &support).unwrap();
        assert!(!base.label.is_empty(), "the name has strokes");
        let above = layer_at(&base, &cfg, 1.5 + 0.15);
        assert!(above.count_on() > 0, "the letters stand above the rim");
        assert_eq!(layer_at(&base, &cfg, 1.5 + 0.35).count_on(), 0, "0.3 mm high");
        // every letter pixel is over the rim's top
        let rim_top = layer_at(&base, &cfg, 1.49);
        let (px, py) = (cfg.pixel_size_x_mm(), cfg.pixel_size_y_mm());
        let mut off = 0;
        let mut total = 0;
        for row in 0..above.height as usize {
            for &(a, b) in above.row(row) {
                for x in a..b {
                    total += 1;
                    if !on(&rim_top, &cfg, (x as f64 + 0.5) * px, (row as f64 + 0.5) * py) {
                        off += 1;
                    }
                }
            }
        }
        assert!(off as f64 <= total as f64 * 0.02, "{off} of {total} letter pixels hang off the rim");
        let j = base.json(0.6);
        assert!(j["label"]["strokes"].as_array().unwrap().len() >= 7, "B R A C K E T");
        // no names, or turned off: no label
        let plain = BasePlan::for_supports(&s, &cfg, &SupportConfig { skate_label_enabled: false, ..support.clone() }).unwrap();
        assert!(plain.json(0.6)["label"].is_null());
    }

    #[test]
    fn the_jet_plane_pattern_stands_a_few_layers_on_the_skate_floor_clear_of_the_feet() {
        let cfg = PrintConfig::default();
        let support = SupportConfig { bed_interface: BedInterface::Skate, support_spacing_mm: 6.0, bed_interface_thickness_mm: 0.3, skate_rim_height_mm: 1.5, skate_label_enabled: false, ..Default::default() };
        // a 5 x 5 grid of posts 5 mm apart: room for planes between them
        let mut s = Vec::new();
        for i in 0..5 {
            for j in 0..5 {
                s.push(post(20.0 + 5.0 * i as f64, 20.0 + 5.0 * j as f64));
            }
        }
        let base = BasePlan::for_supports(&s, &cfg, &support).unwrap();
        assert!(base.logo_count() >= 4, "{} planes", base.logo_count());
        let lh = cfg.layer_height_mm;
        let floor = layer_at(&base, &cfg, 0.3 - lh * 0.5).count_on();
        let logo = layer_at(&base, &cfg, 0.3 + lh * 0.5).count_on();
        let rim = layer_at(&base, &cfg, 0.3 + lh * 3.5).count_on();
        assert!(logo > rim + 100, "the planes stand on the floor: {logo} px with them, {rim} without");
        assert!(floor > logo, "and only on the floor");
        assert_eq!(base.json(0.6)["logo"]["z1"].as_f64().unwrap(), ((0.3 + 3.0 * lh) * 1000.0).round() / 1000.0, "three layers high");
        // no plane pixel within a foot's clear ring
        let l = layer_at(&base, &cfg, 0.3 + lh * 0.5);
        for f in &s {
            for k in 0..36 {
                let a = k as f64 * std::f64::consts::TAU / 36.0;
                let r = f.base_radius + 0.2;
                assert!(!on(&l, &cfg, f.base[0] + r * a.cos(), f.base[1] + r * a.sin()), "a plane runs into the foot at {:?}", f.base);
            }
        }
        let plain = BasePlan::for_supports(&s, &cfg, &SupportConfig { skate_logo_enabled: false, ..support.clone() }).unwrap();
        assert_eq!(plain.logo_count(), 0);
        assert!(plain.json(0.6)["logo"].is_null());
        assert!(layer_at(&plain, &cfg, 0.3 + lh * 0.5).count_on() + 100 < logo, "off: just the rim above the floor");
    }

}
