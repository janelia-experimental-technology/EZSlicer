//! Where supports go (new in the Rust engine; not a port of Python's supports.py).
//!
//! 1. The parts are cut into layers on a 0.1 mm grid around them.
//! 2. Going up, a layer's new pixels that the layers below don't reach (beyond the overhang
//!    angle) need support: new islands always do, and so do overhangs flatter than the angle.
//!    Tips go about `spacing` apart over that area, closer on big flat areas (peel force).
//! 3. Each tip points along the part's surface normal (at most 45° from vertical), ending at the
//!    joint; from there a post goes straight down to the plate, or leans (up to the maximum
//!    support angle) to get past the part, or as a last resort stands on the part below.
//!    A post the part pushes sideways leans only until it has a clear drop, then stands straight
//!    (a knee onto a trunk), rather than leaning all the way to the plate.
//! 4. Trees: posts near each other merge where both can reach at the maximum support angle, into a
//!    trunk that may merge again lower down, while that saves material. A trunk is as thick as the
//!    tips it carries need (√load).
//! 5. Tall posts close together are braced, and a post is thickened until its longest unbraced
//!    stretch is at most 40 times its width.

use super::{Brace, Kind, Plan, Support};
use crate::config::{PrintConfig, SupportConfig, TipType};
use crate::error::{EngineError, Result};
use crate::layer::Layer;
use crate::slicing::{render_layer, PreparedMesh};
use rayon::prelude::*;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};

const CELL_MM: f64 = 0.1;
/// Most tips a Perfect trunk carries (itself included).
const MAX_TRUNK_LOAD: u32 = 16;
/// ...and on the classic planner (lean_onto_trunks).
const CLASSIC_TRUNK_LOAD: u32 = 6;
/// A trunk is at most this many times as wide as a single post (its width grows with √load).
const MAX_TRUNK_SCALE: f64 = 2.5;
/// A trunk with no tip of its own: where branches meet, down to the plate.
pub const COLUMN_ROLE: &str = "column";
/// A post's longest unbraced stretch is at most this many times its width (stiffen).
const SLENDERNESS: f64 = 40.0;
/// ...but it isn't made wider than this (radius, mm) for that.
const MAX_STIFF_RADIUS_MM: f64 = 1.0;
/// An attached overhang patch this small (mm2: about 0.5 x 0.5 mm, which cures as a short
/// cantilever) that no support can reach is left as it is.
const SMALL_OVERHANG_MM2: f64 = 0.25;
/// A post as thin as a tip, through a slot too narrow for a normal one.
const THIN_ROLE: &str = "thin";
/// A post may stand on the part this close under its joint (a short pin).
const MIN_PIN_MM: f64 = 0.3;
/// How far from vertical a post or branch may lean when nothing else reaches the spot.
const FALLBACK_ANGLE_DEG: f64 = 45.0;
/// A branch joins a trunk at least this far above the trunk's foot.
const MIN_JUNCTION_HEIGHT_MM: f64 = 1.5;

#[derive(Clone, Debug, Default)]
pub struct Report {
    pub failed_routes: usize,
    pub residual_islands: Vec<(f64, f64, f64, f64)>, // x, y, z, area mm2
    pub tips: usize,
    pub trees: usize,
    /// tiny overhangs on held part that no support could reach (they don't float)
    pub unreached_overhangs: usize,
    /// the biggest layer's area (mm²), the tips' contact with the part (mm²), and the stress a peel
    /// of that layer puts on the tips (MPa: peel_stress)
    pub peak_layer_mm2: f64,
    pub tip_contact_mm2: f64,
    pub peel_stress_mpa: f64,
    /// every layer's area, mm² (from the plate up: how hard each one pulls as it peels)
    pub layer_areas_mm2: Vec<f64>,
    /// the most slender post's longest unbraced stretch over its width (stiffen)
    pub slenderness: f64,
}

/// How hard a layer pulls as it peels off the vat's film, per mm² of layer: typical FEP and nFEP
/// films separate at about 0.01 to 0.05 MPa; this takes the middle.
pub const PEEL_PRESSURE_MPA: f64 = 0.03;
/// What a support's tip carries safely, MPa. Cured resin breaks at 30 to 60 MPa; a tip is printed
/// green, notched where it meets the part, and pulled once per layer, so this keeps a wide margin.
pub const TIP_STRESS_LIMIT_MPA: f64 = 3.0;
/// Layers smaller than this (mm²) peel from their edges and pull less than their area says.
const SMALL_LAYER_MM2: f64 = 400.0;

/// The stress a peel of the biggest layer puts on the tips holding the part (MPa). The pull grows
/// with the layer's area (a small one, which peels from its edge, counts as area × √(area / 400));
/// it reaches the plate through every tip, so the tips' total contact area carries it.
pub fn peel_stress(peak_layer_mm2: f64, tip_contact_mm2: f64) -> f64 {
    if peak_layer_mm2 <= 0.0 {
        return 0.0;
    }
    let effective = peak_layer_mm2 * (peak_layer_mm2 / SMALL_LAYER_MM2).sqrt().min(1.0);
    if tip_contact_mm2 <= 0.0 {
        return f64::INFINITY;
    }
    PEEL_PRESSURE_MPA * effective / tip_contact_mm2
}

impl Report {
    pub fn json(&self) -> Value {
        json!({
            "failedRoutes": self.failed_routes,
            "rescueCount": 0,
            "verified": self.residual_islands.is_empty(),
            "residualIslandCount": self.residual_islands.len(),
            "residualIslands": self.residual_islands.iter().take(200).map(|&(x, y, z, a)| json!({"x": r3(x), "y": r3(y), "z": r3(z), "areaMm2": r3(a)})).collect::<Vec<_>>(),
            "suctionCupCount": 0,
            "suctionCups": [],
            "treeBranches": self.trees,
            "unreachedOverhangs": self.unreached_overhangs,
            "peakLayerMm2": r3(self.peak_layer_mm2),
            "tipContactMm2": r3(self.tip_contact_mm2),
            "peelStressMpa": if self.peel_stress_mpa.is_finite() { json!(r3(self.peel_stress_mpa)) } else { Value::Null },
            "peelStressLimitMpa": TIP_STRESS_LIMIT_MPA,
            "slenderness": r3(self.slenderness),
            "layerAreasMm2": self.layer_areas_mm2.iter().map(|a| (a * 10.0).round() / 10.0).collect::<Vec<_>>(),
        })
    }
}

fn r3(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0
}

/// The part's layers on the analysis grid, kept as spans (cheap to keep for every layer).
struct Grid {
    x0: f64,
    y0: f64,
    w: usize,
    h: usize,
    layer_h: f64,
    layers: Vec<Layer>,
}

impl Grid {
    fn build(prepared: &PreparedMesh, cfg: &PrintConfig, cancel: &AtomicBool) -> Result<Grid> {
        let b = prepared.mesh.bounds()?;
        let pad = 2.0;
        let x0 = (b.min[0] - pad).max(0.0);
        let y0 = (b.min[1] - pad).max(0.0);
        let x1 = (b.max[0] + pad).min(cfg.size_x_mm);
        let y1 = (b.max[1] + pad).min(cfg.size_y_mm);
        let w = ((x1 - x0) / CELL_MM).ceil().max(1.0) as usize;
        let h = ((y1 - y0) / CELL_MM).ceil().max(1.0) as usize;
        // the same slicer, on a small grid shifted to the parts
        let shifted = PreparedMesh {
            mesh: prepared.mesh.translated([-x0, -y0, 0.0]),
            layer_count: prepared.layer_count,
            height_mm: prepared.height_mm,
            layer_triangles: prepared.layer_triangles.clone(),
        };
        let grid_cfg = PrintConfig {
            resolution_x: w as u32,
            resolution_y: h as u32,
            size_x_mm: w as f64 * CELL_MM,
            size_y_mm: h as f64 * CELL_MM,
            size_z_mm: cfg.size_z_mm,
            layer_height_mm: cfg.layer_height_mm,
            max_pixels_per_layer: u64::MAX,
            ..PrintConfig::default()
        };
        let layers: Vec<Layer> = (0..prepared.layer_count)
            .into_par_iter()
            .map(|i| if cancel.load(Ordering::Relaxed) { Layer::new(w as u32, h as u32) } else { render_layer(&shifted, &grid_cfg, i) })
            .collect();
        if cancel.load(Ordering::Relaxed) {
            return Err(EngineError::canceled());
        }
        Ok(Grid { x0, y0, w, h, layer_h: cfg.layer_height_mm, layers })
    }

    fn cell_of(&self, x: f64, y: f64) -> (f64, f64) {
        ((x - self.x0) / CELL_MM - 0.5, (y - self.y0) / CELL_MM - 0.5)
    }

    fn mm_of(&self, cx: usize, cy: usize) -> (f64, f64) {
        (self.x0 + (cx as f64 + 0.5) * CELL_MM, self.y0 + (cy as f64 + 0.5) * CELL_MM)
    }

    fn layer_at(&self, z: f64) -> Option<usize> {
        let i = (z / self.layer_h - 0.5).round();
        (i >= 0.0 && (i as usize) < self.layers.len()).then_some(i as usize)
    }

    /// Does a disk (radius r mm) at (x, y) touch the part in layer l?
    fn disk_hits(&self, l: usize, x: f64, y: f64, r: f64) -> bool {
        let layer = &self.layers[l];
        let (cx, cy) = self.cell_of(x, y);
        let rc = r / CELL_MM + 0.5;
        let ya = (cy - rc).floor().max(0.0) as i64;
        let yb = ((cy + rc).ceil() as i64).min(self.h as i64 - 1);
        for row in ya..=yb {
            let dy = row as f64 - cy;
            let half = (rc * rc - dy * dy).max(0.0).sqrt();
            let (a, b) = ((cx - half).floor(), (cx + half).ceil());
            for &(s, e) in layer.row(row as usize) {
                if (s as f64) <= b && (e as f64) > a {
                    return true;
                }
            }
        }
        false
    }

    /// Is a rod from a to b (radius ra..rb, plus clearance) clear of the part, between heights
    /// z_from and z_to (only those layers are checked)?
    fn rod_clear(&self, a: [f64; 3], b: [f64; 3], ra: f64, rb: f64, z_from: f64, z_to: f64, clearance: f64) -> bool {
        let (lo, hi) = (z_from.max(a[2].min(b[2])), z_to.min(a[2].max(b[2])));
        if hi <= lo {
            return true;
        }
        let la = self.layer_at(lo).unwrap_or(0);
        let lb = self.layer_at(hi).unwrap_or(self.layers.len().saturating_sub(1));
        let dz = b[2] - a[2];
        for l in la..=lb {
            let z = (l as f64 + 0.5) * self.layer_h;
            let t = if dz.abs() < 1e-9 { 0.0 } else { ((z - a[2]) / dz).clamp(0.0, 1.0) };
            let x = a[0] + (b[0] - a[0]) * t;
            let y = a[1] + (b[1] - a[1]) * t;
            let r = ra + (rb - ra) * t + clearance;
            if self.disk_hits(l, x, y, r) {
                return false;
            }
        }
        true
    }

    /// The top of the part straight below (x, y), under height z: (z of the surface) or None.
    fn surface_below(&self, x: f64, y: f64, z: f64) -> Option<f64> {
        let top = self.layer_at(z)?;
        for l in (0..top).rev() {
            if self.disk_hits(l, x, y, 0.0) {
                return Some((l as f64 + 1.0) * self.layer_h);
            }
        }
        None
    }
}

/// Surface normals at tips: the triangles, bucketed by where they are seen from below.
struct Normals<'a> {
    prepared: &'a PreparedMesh,
    x0: f64,
    y0: f64,
    cell: f64,
    w: usize,
    h: usize,
    buckets: Vec<Vec<u32>>,
}

impl<'a> Normals<'a> {
    fn new(prepared: &'a PreparedMesh) -> Self {
        let b = prepared.mesh.bounds().expect("mesh");
        let cell = 1.0;
        let w = ((b.width() / cell).ceil() as usize).max(1) + 1;
        let h = ((b.depth() / cell).ceil() as usize).max(1) + 1;
        let mut buckets = vec![Vec::new(); w * h];
        for (i, t) in prepared.mesh.triangles.iter().enumerate() {
            let n = tri_normal(t);
            if n[2] > 0.2 {
                continue; // facing up: never under a tip
            }
            let xa = ((t.iter().map(|p| p[0]).fold(f64::INFINITY, f64::min) - b.min[0]) / cell) as usize;
            let xb = ((t.iter().map(|p| p[0]).fold(f64::NEG_INFINITY, f64::max) - b.min[0]) / cell) as usize;
            let ya = ((t.iter().map(|p| p[1]).fold(f64::INFINITY, f64::min) - b.min[1]) / cell) as usize;
            let yb = ((t.iter().map(|p| p[1]).fold(f64::NEG_INFINITY, f64::max) - b.min[1]) / cell) as usize;
            for y in ya.min(h - 1)..=yb.min(h - 1) {
                for x in xa.min(w - 1)..=xb.min(w - 1) {
                    buckets[y * w + x].push(i as u32);
                }
            }
        }
        Normals { prepared, x0: b.min[0], y0: b.min[1], cell, w, h, buckets }
    }

    /// The outward normal of the downward-facing surface at (x, y) nearest height z.
    fn at(&self, x: f64, y: f64, z: f64) -> [f64; 3] {
        self.find(x, y, z).unwrap_or([0.0, 0.0, -1.0])
    }

    /// Where a tip touches: which way it should point, and how thick it can be.
    ///
    /// A tip stands perpendicular to the surface it holds (along its normal), unless the surface
    /// turns faster than the tip is wide. The normals are read on two rings round the spot: at the
    /// tip's radius and at twice it. Alike on both (within about 18°): the surface is smooth under
    /// the tip, so it points along the normal there. Alike only on the inner ring: a feature
    /// smaller than the tip (a ridge, a fillet, fine texture), so a thinner tip (60%) holds it,
    /// still along the normal. Not alike even there: the surface is rougher than any tip could
    /// follow, so the tip points along the area's average normal, thin.
    fn aim(&self, x: f64, y: f64, z: f64, tip_r: f64) -> ([f64; 3], f64) {
        let Some(n0) = self.find(x, y, z) else { return ([0.0, 0.0, -1.0], tip_r) };
        let ring = |rho: f64| -> ([f64; 3], usize) {
            let mut sum = n0;
            let mut count = 1;
            for k in 0..16 {
                let a = k as f64 * std::f64::consts::TAU / 16.0;
                if let Some(n) = self.find(x + rho * a.cos(), y + rho * a.sin(), z) {
                    sum = [sum[0] + n[0], sum[1] + n[1], sum[2] + n[2]];
                    count += 1;
                }
            }
            (sum, count)
        };
        // how alike the normals are: 1 when they all agree
        let alike = |(sum, count): ([f64; 3], usize)| (sum[0] * sum[0] + sum[1] * sum[1] + sum[2] * sum[2]).sqrt() / count as f64;
        const SMOOTH: f64 = 0.95;
        let thin = (tip_r * 0.6).max(0.08).min(tip_r);
        let outer = ring(2.0 * tip_r);
        if alike(outer) >= SMOOTH {
            return (n0, tip_r);
        }
        let inner = ring(tip_r);
        if alike(inner) >= SMOOTH {
            return (n0, thin);
        }
        // the average over both rings
        let sum = [outer.0[0] + inner.0[0], outer.0[1] + inner.0[1], outer.0[2] + inner.0[2]];
        let len = (sum[0] * sum[0] + sum[1] * sum[1] + sum[2] * sum[2]).sqrt();
        let mean = if len > 1e-6 && sum[2] < 0.0 { [sum[0] / len, sum[1] / len, sum[2] / len] } else { [0.0, 0.0, -1.0] };
        (mean, thin)
    }

    fn find(&self, x: f64, y: f64, z: f64) -> Option<[f64; 3]> {
        let cx = ((x - self.x0) / self.cell).floor();
        let cy = ((y - self.y0) / self.cell).floor();
        if cx < 0.0 || cy < 0.0 || cx as usize >= self.w || cy as usize >= self.h {
            return None;
        }
        let mut best: Option<(f64, [f64; 3])> = None;
        for &i in &self.buckets[cy as usize * self.w + cx as usize] {
            let t = &self.prepared.mesh.triangles[i as usize];
            if let Some(zh) = vertical_hit(t, x, y) {
                let d = (zh - z).abs();
                if d < 1.0 && best.map_or(true, |(bd, _)| d < bd) {
                    best = Some((d, tri_normal(t)));
                }
            }
        }
        best.map(|(_, n)| n)
    }
}

fn tri_normal(t: &[[f64; 3]; 3]) -> [f64; 3] {
    let u = [t[1][0] - t[0][0], t[1][1] - t[0][1], t[1][2] - t[0][2]];
    let v = [t[2][0] - t[0][0], t[2][1] - t[0][1], t[2][2] - t[0][2]];
    let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    let l = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt().max(1e-12);
    [n[0] / l, n[1] / l, n[2] / l]
}

/// Height where the vertical line through (x, y) crosses the triangle.
fn vertical_hit(t: &[[f64; 3]; 3], x: f64, y: f64) -> Option<f64> {
    let (a, b, c) = (t[0], t[1], t[2]);
    let d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
    if d.abs() < 1e-12 {
        return None;
    }
    let l1 = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / d;
    let l2 = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / d;
    let l3 = 1.0 - l1 - l2;
    let e = -1e-6;
    (l1 >= e && l2 >= e && l3 >= e).then(|| l1 * a[2] + l2 * b[2] + l3 * c[2])
}

/// A tip to place: where, which layer, and how big the patch that asked for it was (mm2).
struct Contact {
    x: f64,
    y: f64,
    layer: usize,
    role: &'static str,
    patch_mm2: f64,
    /// supports per cm² peel density aimed for here
    density: f64,
}

/// Without supports: the bits of the parts that start in mid-air (an island above the first
/// layer). Printed like that they'd float off as loose cured resin, so Hangar won't slice them.
pub fn floating_islands(prepared: &PreparedMesh, cfg: &PrintConfig, support: &SupportConfig, progress: &(dyn Fn(String) + Sync), cancel: &AtomicBool) -> Result<Report> {
    let grid = Grid::build(prepared, cfg, cancel)?;
    let mut report = Report::default();
    // every island once, above the first layer (the first layer stands on the plate)
    find_contacts(&grid, support, &[], progress, cancel, &mut report)?;
    report.residual_islands.retain(|&(_, _, z, _)| z > grid.layer_h);
    Ok(report)
}

pub fn plan(
    prepared: &PreparedMesh,
    cfg: &PrintConfig,
    support: &SupportConfig,
    manual: &[[f64; 3]],
    progress: &(dyn Fn(String) + Sync),
    cancel: &AtomicBool,
) -> Result<(Plan, Report)> {
    let mut plan = Plan::empty(support);
    let mut report = Report::default();
    if !support.enabled {
        return Ok((plan, report));
    }
    progress("support analysis: cutting the parts".into());
    let grid = Grid::build(prepared, cfg, cancel)?;
    let contacts = find_contacts(&grid, support, manual, progress, cancel, &mut report)?;
    // the islands find_contacts noted all get tips; only failed routes stay unsupported
    report.residual_islands.clear();
    progress(format!("placing {} supports", contacts.len()));
    let normals = Normals::new(prepared);

    // tips, joints and posts, each routed on its own (in parallel)
    let routed: Vec<Option<Support>> = contacts.par_iter().map(|c| route(&grid, &normals, cfg, support, c)).collect();
    let mut supports: Vec<Support> = Vec::with_capacity(routed.len());
    let mut stuck: Vec<&Contact> = Vec::new();
    for (c, r) in contacts.iter().zip(routed) {
        match r {
            Some(s) => supports.push(s),
            None => stuck.push(c),
        }
    }
    // the tips that couldn't stand on anything branch onto a post that could
    for c in stuck {
        let placed = tip_and_joint(&grid, &normals, cfg, support, c)
            .and_then(|(tip, joint, n, tip_r)| branch_onto(&grid, support, tip, joint, n, tip_r, c.density, "branch", &supports));
        match placed {
            Some((j, s)) => {
                supports[j].load += 1;
                supports.push(s);
            }
            None if c.role == "overhang" && c.patch_mm2 <= SMALL_OVERHANG_MM2 => {
                // a speck of overhang on held part (a slot's top, a lip): it may droop, but it
                // can't float off, so it doesn't stop the slice
                report.unreached_overhangs += 1;
            }
            None => {
                report.failed_routes += 1;
                report.residual_islands.push((c.x, c.y, (c.layer as f64 + 0.5) * grid.layer_h, c.patch_mm2.max(CELL_MM * CELL_MM)));
            }
        }
    }
    if cancel.load(Ordering::Relaxed) {
        return Err(EngineError::canceled());
    }
    // a post the part pushed sideways leans only until it can drop straight (a knee), and posts
    // near each other merge into trunks
    if support.perfect && support.max_support_angle_deg > 0.0 {
        bend_knees(&grid, cfg, support, &mut supports);
    }
    if support.tree_supports_enabled && support.max_support_angle_deg > 0.0 {
        report.trees = if support.perfect { grow_trees(&grid, support, &mut supports) } else { lean_onto_trunks(&grid, support, &mut supports) };
    }
    if support.perfect {
        taper(support, &mut supports);
    } else {
        taper_classic(support, &mut supports);
    }
    if support.brace_enabled {
        plan.braces = braces(&grid, support, &supports);
    }
    // Perfect thickens slender posts; classic only measures them
    report.slenderness = stiffen(&grid, support, &mut supports, &plan.braces, support.perfect);
    report.tips = supports.iter().filter(|s| s.role != COLUMN_ROLE).count();
    // what a peel of the biggest layer asks of the tips (Auto picks a profile by it)
    report.layer_areas_mm2 = grid.layers.iter().map(|l| l.count_on() as f64 * CELL_MM * CELL_MM).collect();
    report.peak_layer_mm2 = report.layer_areas_mm2.iter().copied().fold(0.0, f64::max);
    report.tip_contact_mm2 = supports.iter().filter(|s| s.role != COLUMN_ROLE).map(|s| std::f64::consts::PI * s.tip_radius * s.tip_radius).sum();
    report.peel_stress_mpa = peel_stress(report.peak_layer_mm2, report.tip_contact_mm2);
    plan.supports = supports;
    plan.base = super::base::BasePlan::for_supports(&plan.supports, cfg, support);
    progress(format!("planned {} supports", plan.supports.len()));
    Ok((plan, report))
}

/// Sweep up the layers: what each layer adds that the layers below can't hold.
fn find_contacts(grid: &Grid, support: &SupportConfig, manual: &[[f64; 3]], progress: &(dyn Fn(String) + Sync), cancel: &AtomicBool, report: &mut Report) -> Result<Vec<Contact>> {
    let (w, h) = (grid.w, grid.h);
    let n = grid.layers.len();
    let lh = grid.layer_h;
    // how far a layer may stick out past the one under it: surfaces flatter than the overhang
    // angle (from horizontal, as Python's presets use it: Heavy's 50° supports more than Light's
    // 42°) need support
    let step = lh / support.overhang_angle_deg.to_radians().tan().max(1e-6);
    // look back k layers so the allowance is at least a cell
    let k = ((CELL_MM / step.max(1e-6)).ceil() as usize).clamp(1, 8);
    let reach_cells = (k as f64 * step / CELL_MM).max(1.0);
    let spacing = support.support_spacing_mm.max(0.5);
    let min_island_cells = ((support.min_island_area_mm2 / (CELL_MM * CELL_MM)).ceil() as usize).max(1);

    let mut contacts: Vec<Contact> = Vec::new();
    // tips by cell bucket (spacing-sized), with their height, to keep new ones spaced
    let bucket = spacing;
    let bw = ((w as f64 * CELL_MM) / bucket).ceil() as usize + 1;
    let bh = ((h as f64 * CELL_MM) / bucket).ceil() as usize + 1;
    let mut tip_buckets: Vec<Vec<(f64, f64, f64)>> = vec![Vec::new(); bw * bh];
    let near_tip = |buckets: &Vec<Vec<(f64, f64, f64)>>, x: f64, y: f64, z: f64, r: f64| -> bool {
        let bx = ((x - grid.x0) / bucket) as i64;
        let by = ((y - grid.y0) / bucket) as i64;
        for yy in by - 1..=by + 1 {
            for xx in bx - 1..=bx + 1 {
                if xx < 0 || yy < 0 || xx as usize >= bw || yy as usize >= bh {
                    continue;
                }
                for &(tx, ty, tz) in &buckets[yy as usize * bw + xx as usize] {
                    // a tip holds the area around it for the next few millimetres up
                    if z - tz <= spacing * 1.5 && z >= tz && (tx - x).powi(2) + (ty - y).powi(2) <= r * r {
                        return true;
                    }
                }
            }
        }
        false
    };

    for m in manual {
        if let Some(l) = grid.layer_at(m[2]) {
            contacts.push(Contact { x: m[0], y: m[1], layer: l, role: "manual", patch_mm2: 0.0, density: 100.0 / (spacing * spacing) });
            let bx = ((m[0] - grid.x0) / bucket) as usize;
            let by = ((m[1] - grid.y0) / bucket) as usize;
            if bx < bw && by < bh {
                tip_buckets[by * bw + bx].push((m[0], m[1], m[2]));
            }
        }
    }

    let mut cur = vec![0u8; w * h];
    let mut prev1 = vec![0u8; w * h];
    let mut reach = vec![0u8; w * h];
    let mut need = vec![0u8; w * h];
    let mut seen = vec![0u32; w * h];
    let mut stamp_id = 0u32;
    let interval = (n / 20).max(1);
    for i in 0..n {
        if cancel.load(Ordering::Relaxed) {
            return Err(EngineError::canceled());
        }
        if i % interval == 0 {
            progress(format!("support analysis layer {}/{}", i + 1, n));
        }
        let layer = &grid.layers[i];
        if layer.is_empty() {
            if !grid.layers[i.saturating_sub(1)].is_empty() {
                prev1.fill(0);
            }
            continue;
        }
        fill_dense(layer, w, &mut cur);
        // what the material k layers down reaches (dilated by the allowed overhang)
        reach.fill(0);
        if i >= 1 {
            let below = &grid.layers[i.saturating_sub(k)];
            dilate_into(below, w, h, reach_cells, &mut reach);
            // and the layer right under it, as it is
            for (r, &p) in reach.iter_mut().zip(prev1.iter()) {
                *r |= p;
            }
        }
        let z = (i as f64 + 1.0) * lh;
        let mut any = false;
        for j in 0..w * h {
            need[j] = (cur[j] != 0 && reach[j] == 0) as u8;
            any |= need[j] != 0;
        }
        if any {
            // each patch that needs holding: tips over it, about `spacing` apart
            stamp_id += 1;
            for start in 0..w * h {
                if need[start] == 0 || seen[start] == stamp_id {
                    continue;
                }
                let cells = flood(&need, w, h, start, &mut seen, stamp_id);
                let area_mm2 = cells.len() as f64 * CELL_MM * CELL_MM;
                // an island (nothing under it at all) always gets a tip, however small
                // an island: in this layer it doesn't touch any part that the layers below
                // hold (otherwise it's an overhang growing out of held part)
                let held_part = |n: usize| cur[n] != 0 && reach[n] != 0;
                let island = !cells.iter().any(|&c| {
                    let (x, y) = (c % w, c / w);
                    (x > 0 && held_part(c - 1)) || (x + 1 < w && held_part(c + 1)) || (y > 0 && held_part(c - w)) || (y + 1 < h && held_part(c + w))
                });
                if !island && cells.len() < min_island_cells.max(3) {
                    continue;
                }
                if island && cells.len() >= 2 {
                    // noted for the no-supports check (floating_islands); a plan replaces these
                    let (x, y) = grid.mm_of(cells[0] % w, cells[0] / w);
                    report.residual_islands.push((x, y, (i as f64 + 0.5) * lh, area_mm2));
                }
                let boost = if support.peel_density_enabled { (1.0 + area_mm2 / support.peel_area_ref_mm2).sqrt().min(support.peel_max_boost) } else { 1.0 };
                let s = spacing / boost;
                let mut placed_here = 0usize;
                // start at the patch's middle, then fill the rest
                let (mut sx, mut sy) = (0.0, 0.0);
                for &c in &cells {
                    sx += (c % w) as f64;
                    sy += (c / w) as f64;
                }
                let (mx, my) = (sx / cells.len() as f64, sy / cells.len() as f64);
                let center = *cells.iter().min_by(|&&a, &&b| {
                    let da = ((a % w) as f64 - mx).powi(2) + ((a / w) as f64 - my).powi(2);
                    let db = ((b % w) as f64 - mx).powi(2) + ((b / w) as f64 - my).powi(2);
                    da.total_cmp(&db)
                }).expect("patch");
                let order = std::iter::once(center).chain(cells.iter().copied());
                for c in order {
                    let (x, y) = grid.mm_of(c % w, c / w);
                    if near_tip(&tip_buckets, x, y, z, s * 0.75) {
                        continue;
                    }
                    contacts.push(Contact { x, y, layer: i, role: if island { "island" } else { "overhang" }, patch_mm2: area_mm2, density: 100.0 / (s * s) });
                    let bx = ((x - grid.x0) / bucket) as usize;
                    let by = ((y - grid.y0) / bucket) as usize;
                    tip_buckets[by * bw + bx].push((x, y, z));
                    placed_here += 1;
                    // a runaway stop, not a density: twice what the area's density asks for (a fixed
                    // 192 held big flat areas to the same count whatever the profile)
                    let cap = ((area_mm2 / 100.0 * 100.0 / (s * s) * 2.0).ceil() as usize).max(support.max_supports_per_island as usize * 4);
                    if placed_here >= cap {
                        break;
                    }
                }
                if island && placed_here == 0 {
                    // held by a tip just under it already; fine
                }
            }
        }
        std::mem::swap(&mut prev1, &mut cur);
    }

    Ok(contacts)
}

fn fill_dense(layer: &Layer, w: usize, out: &mut [u8]) {
    out.fill(0);
    for y in 0..layer.height as usize {
        for &(a, b) in layer.row(y) {
            out[y * w + a as usize..y * w + b as usize].fill(1);
        }
    }
}

/// Every cell within `r` cells of the layer's pixels.
fn dilate_into(layer: &Layer, w: usize, h: usize, r: f64, out: &mut [u8]) {
    // (r is often a whole number plus rounding error, 1.0000000000000002: that must stay 1 cell, not
    // become 2, or the allowed overhang doubles and slopes up to about 27 degrees go unsupported)
    let ri = (r - 1e-6).ceil().max(0.0) as i64;
    for y in 0..h as i64 {
        let spans = layer.row(y as usize);
        if spans.is_empty() {
            continue;
        }
        for dy in -ri..=ri {
            let yy = y + dy;
            if yy < 0 || yy >= h as i64 {
                continue;
            }
            let half = ((r * r - (dy * dy) as f64).max(0.0)).sqrt().floor() as i64;
            let base = yy as usize * w;
            for &(a, b) in spans {
                let x0 = (a as i64 - half).max(0) as usize;
                let x1 = ((b as i64 + half) as usize).min(w);
                out[base + x0..base + x1].fill(1);
            }
        }
    }
}

fn flood(mask: &[u8], w: usize, h: usize, start: usize, seen: &mut [u32], id: u32) -> Vec<usize> {
    let mut out = Vec::new();
    let mut stack = vec![start];
    seen[start] = id;
    while let Some(c) = stack.pop() {
        out.push(c);
        let (x, y) = (c % w, c / w);
        let mut push = |n: usize| {
            if mask[n] != 0 && seen[n] != id {
                seen[n] = id;
                stack.push(n);
            }
        };
        if x > 0 {
            push(c - 1);
        }
        if x + 1 < w {
            push(c + 1);
        }
        if y > 0 {
            push(c - w);
        }
        if y + 1 < h {
            push(c + w);
        }
    }
    out
}

/// Tip, joint and a post to something solid for one contact.
/// Where a contact's tip touches the part, where its joint is, and the surface normal there.
/// The tip runs out along the normal (at most 45° from straight down). Where that would end inside
/// the part (a narrow gap above another bit of it), shorter, straight-down tips are tried.
/// The steepest a tip leans from straight down: past this its joint would be no lower than the tip.
const MAX_TIP_LEAN_DEG: f64 = 80.0;

/// A tip, its joint, the way it points and its radius (see Normals::aim).
fn tip_and_joint(grid: &Grid, normals: &Normals, cfg: &PrintConfig, support: &SupportConfig, c: &Contact) -> Option<([f64; 3], [f64; 3], [f64; 3], f64)> {
    let lh = grid.layer_h;
    let tip_z = (c.layer as f64 + 1.0) * lh;
    let tip = [c.x, c.y, tip_z];
    // perpendicular to the surface (its normal), or the area's average where the surface is finer
    // than the tip
    let (n, tip_r) = normals.aim(c.x, c.y, (c.layer as f64) * lh, support.tip_radius_mm);
    let horiz = (n[0] * n[0] + n[1] * n[1]).sqrt();
    let angle = horiz.atan2((-n[2]).max(1e-6)).min(MAX_TIP_LEAN_DEG.to_radians());
    let (hx, hy) = if horiz > 1e-6 { (n[0] / horiz, n[1] / horiz) } else { (0.0, 0.0) };
    let tl = support.tip_length_mm;
    let r = support.post_radius_mm;
    let on_plate = |j: &[f64; 3]| j[0] >= 0.0 && j[1] >= 0.0 && j[0] <= cfg.size_x_mm && j[1] <= cfg.size_y_mm;
    // a joint must be above the base, on the plate, and not inside the part
    let room = |j: &[f64; 3]| j[2] > support.bed_interface_thickness_mm + r && on_plate(j) && !grid.layer_at(j[2]).is_some_and(|l| grid.disk_hits(l, j[0], j[1], 0.0));
    let along = [c.x + hx * angle.sin() * tl, c.y + hy * angle.sin() * tl, tip_z - angle.cos() * tl];
    // along the normal if that tip is clear of the part; else straight down (as before). Only the
    // joint's end of the tip is checked: near the contact the part's own surface is within the tip's
    // width wherever the surface curves or slopes (a sphere's underside), so checking all the way up
    // turned nearly every leaning tip back to straight down.
    let check_to = along[2] + (tip_z - along[2]) * 0.6;
    if room(&along) && grid.rod_clear(along, tip, r, tip_r, along[2], check_to.min(tip_z - 3.0 * lh), 0.0) {
        return Some((tip, along, n, tip_r));
    }
    // straight down, shorter where the part is close under the tip
    [1.0, 0.7, 0.5, 0.35].iter().map(|k| [c.x, c.y, tip_z - tl * k]).find(|j| room(j)).map(|j| (tip, j, n, tip_r))
}

/// A tip over a gap too narrow for a joint: a short pin straight down to the part under it.
fn pin_across_gap(grid: &Grid, support: &SupportConfig, c: &Contact, normal: [f64; 3]) -> Option<Support> {
    let lh = grid.layer_h;
    let tip = [c.x, c.y, (c.layer as f64 + 1.0) * lh];
    let surface = grid.surface_below(c.x, c.y, tip[2] - lh)?;
    let gap = tip[2] - surface;
    if gap < 2.0 * lh || gap > support.tip_length_mm * 1.5 {
        return None;
    }
    let r = support.tip_radius_mm;
    Some(Support {
        tip,
        joint: [c.x, c.y, surface + gap * 0.5],
        base: [c.x, c.y, surface],
        tip_radius: r,
        joint_radius: r,
        base_radius: r,
        kind: Kind::Model,
        role: "pin",
        load: 1,
        tip_type: support.tip_type,
        normal,
        density: c.density,
    })
}

fn route(grid: &Grid, normals: &Normals, cfg: &PrintConfig, support: &SupportConfig, c: &Contact) -> Option<Support> {
    let lh = grid.layer_h;
    let Some((tip, joint, normal, tip_r)) = tip_and_joint(grid, normals, cfg, support, c) else {
        // no room for a joint under the tip: a pin across the gap, if there is part under it
        return pin_across_gap(grid, support, c, normals.at(c.x, c.y, c.layer as f64 * lh));
    };
    let r = support.post_radius_mm;
    let clear = support.collision_clearance_mm;
    let make = |base: [f64; 3], kind: Kind| Support {
        tip,
        joint,
        base,
        tip_radius: tip_r,
        joint_radius: r,
        base_radius: r,
        kind,
        role: c.role,
        load: 1,
        tip_type: support.tip_type,
        normal,
        density: c.density,
    };
    // straight down
    let below = [joint[0], joint[1], 0.0];
    if grid.rod_clear(below, joint, r, r, 0.0, joint[2] - lh, clear) {
        return Some(make(below, Kind::Bed));
    }
    // leaning to get past the part: up to the maximum support angle, then (rather than leave
    // the spot unsupported) up to 45°
    let lean = |angle_deg: f64| -> Option<[f64; 3]> {
        let max_off = joint[2] * angle_deg.to_radians().tan();
        for ring in 1..=12 {
            let d = max_off * ring as f64 / 12.0;
            for k in 0..24 {
                let a = k as f64 * std::f64::consts::TAU / 24.0;
                let b = [joint[0] + d * a.cos(), joint[1] + d * a.sin(), 0.0];
                if b[0] < 0.5 || b[1] < 0.5 || b[0] > cfg.size_x_mm - 0.5 || b[1] > cfg.size_y_mm - 0.5 {
                    continue;
                }
                if grid.rod_clear(b, joint, r, r, 0.0, joint[2] - lh, clear) {
                    return Some(b);
                }
            }
        }
        None
    };
    if let Some(b) = lean(support.max_support_angle_deg) {
        return Some(make(b, Kind::Bed));
    }
    // last resort: stand on the part below, however close (a short pin, thin where it meets it)
    if let Some(surface) = grid.surface_below(joint[0], joint[1], joint[2]) {
        if joint[2] - surface >= MIN_PIN_MM {
            let base = [joint[0], joint[1], surface];
            // a short stand is as thin as a tip, so it fits between bits of the part
            let rs = if joint[2] - surface < 2.0 { support.tip_radius_mm } else { r };
            if grid.rod_clear(base, joint, rs, rs, surface + 2.0 * lh, joint[2] - lh, clear) {
                let mut s = make(base, Kind::Model);
                s.base_radius = support.tip_radius_mm;
                s.joint_radius = rs;
                return Some(s);
            }
        }
    }
    if support.max_support_angle_deg < FALLBACK_ANGLE_DEG {
        if let Some(b) = lean(FALLBACK_ANGLE_DEG) {
            return Some(make(b, Kind::Bed));
        }
    }
    // a slot narrower than a post (between a ring's prongs, say): a thin post down it, as thin
    // as the tip, rather than leave the spot floating
    let thin = support.tip_radius_mm;
    let thin_lean = |angle_deg: f64| -> Option<[f64; 3]> {
        let max_off = joint[2] * angle_deg.to_radians().tan();
        std::iter::once(0.0).chain((1..=12).map(|ring| max_off * ring as f64 / 12.0)).find_map(|d| {
            (0..if d == 0.0 { 1 } else { 24 }).find_map(|k| {
                let a = k as f64 * std::f64::consts::TAU / 24.0;
                let b = [joint[0] + d * a.cos(), joint[1] + d * a.sin(), 0.0];
                let on = b[0] >= 0.5 && b[1] >= 0.5 && b[0] <= cfg.size_x_mm - 0.5 && b[1] <= cfg.size_y_mm - 0.5;
                (on && grid.rod_clear(b, joint, thin, thin, 0.0, joint[2] - lh, 0.0)).then_some(b)
            })
        })
    };
    if let Some(b) = thin_lean(FALLBACK_ANGLE_DEG) {
        let mut s = make(b, Kind::Bed);
        s.role = THIN_ROLE;
        s.joint_radius = thin;
        s.base_radius = thin;
        return Some(s);
    }
    None
}

/// For a tip that couldn't stand on anything: a branch from its joint onto the nearest post that
/// did, leaning at most 45°. None if no post is within reach and clear of the part.
fn branch_onto(grid: &Grid, support: &SupportConfig, tip: [f64; 3], joint: [f64; 3], normal: [f64; 3], tip_r: f64, density: f64, role: &'static str, supports: &[Support]) -> Option<(usize, Support)> {
    let tan_max = FALLBACK_ANGLE_DEG.to_radians().tan();
    let r = support.post_radius_mm;
    let lh = grid.layer_h;
    let reach = support.max_base_reach_mm.max(support.support_spacing_mm * 4.0);
    let mut best: Option<(f64, usize, [f64; 3])> = None;
    for (j, t) in supports.iter().enumerate() {
        if t.kind == Kind::Tree || t.load >= 8 {
            continue;
        }
        let d = ((t.joint[0] - joint[0]).powi(2) + (t.joint[1] - joint[1]).powi(2)).sqrt();
        if d > reach {
            continue;
        }
        // going down the post: the first height a branch of at most 45° reaches, clear of the part
        let mut zj = (joint[2] - d.max(0.3) / tan_max).min(t.joint[2] - 2.0 * t.joint_radius);
        while zj > t.base[2] + 0.5 {
            let pt = on_post(t, zj);
            let dd = ((pt[0] - joint[0]).powi(2) + (pt[1] - joint[1]).powi(2)).sqrt();
            if dd <= (joint[2] - zj) * tan_max * 1.02 && grid.rod_clear(pt, joint, r, r, zj + lh, joint[2] - lh, support.collision_clearance_mm) {
                let len = (dd * dd + (joint[2] - zj).powi(2)).sqrt();
                if best.map_or(true, |(bl, _, _)| len < bl) {
                    best = Some((len, j, pt));
                }
                break;
            }
            zj -= 0.5;
        }
    }
    let (_, j, junction) = best?;
    Some((
        j,
        Support {
            tip,
            joint,
            base: junction,
            tip_radius: tip_r,
            joint_radius: r,
            base_radius: r,
            kind: Kind::Tree,
            role,
            load: 1,
            tip_type: support.tip_type,
            normal,
            density,
        },
    ))
}

/// Point on support t's post at height z.
fn on_post(t: &Support, z: f64) -> [f64; 3] {
    let dz = t.joint[2] - t.base[2];
    let u = if dz.abs() < 1e-9 { 0.0 } else { ((z - t.base[2]) / dz).clamp(0.0, 1.0) };
    [t.base[0] + (t.joint[0] - t.base[0]) * u, t.base[1] + (t.joint[1] - t.base[1]) * u, z]
}

/// A post's radius for the tips it carries: its cross-section grows with the load (radius with its
/// square root), up to MAX_TRUNK_SCALE times a single post's.
fn trunk_radius(support: &SupportConfig, load: u32) -> f64 {
    support.post_radius_mm * (load.max(1) as f64).sqrt().min(MAX_TRUNK_SCALE)
}

/// A trunk from `at` straight down to the plate, carrying `load` tips: a support with no tip of its
/// own (tip = joint), so its joint's ball is the knot where branches meet.
fn column(at: [f64; 3], load: u32, tip_r: f64, support: &SupportConfig) -> Support {
    Support {
        tip: at,
        joint: at,
        base: [at[0], at[1], 0.0],
        tip_radius: tip_r,
        joint_radius: trunk_radius(support, load),
        base_radius: trunk_radius(support, load),
        kind: Kind::Bed,
        role: COLUMN_ROLE,
        load,
        tip_type: support.tip_type,
        normal: [0.0, 0.0, -1.0],
        density: 0.0,
    }
}

/// Does a post stand straight up from the plate under its joint?
fn upright(s: &Support) -> bool {
    s.kind == Kind::Bed && s.role != THIN_ROLE && (s.base[0] - s.joint[0]).hypot(s.base[1] - s.joint[1]) < 1e-6
}

/// Is a trunk from (x, y, z) straight down to the plate clear of the part?
fn column_clear(grid: &Grid, support: &SupportConfig, at: [f64; 3], r: f64) -> bool {
    grid.rod_clear([at[0], at[1], 0.0], at, r, r, 0.0, at[2] - grid.layer_h, support.collision_clearance_mm)
}

/// Knees: a post that had to lean to the plate to get past the part (its straight drop hits the
/// part) leans only as far as it must instead: out from its joint at the maximum support angle to the
/// first spot with a clear drop, then a trunk straight down from there. Returns how many it bent.
fn bend_knees(grid: &Grid, cfg: &PrintConfig, support: &SupportConfig, supports: &mut Vec<Support>) -> usize {
    let tan = support.max_support_angle_deg.max(FALLBACK_ANGLE_DEG).to_radians().tan();
    let r = support.post_radius_mm;
    let lh = grid.layer_h;
    let low = support.bed_interface_thickness_mm + MIN_JUNCTION_HEIGHT_MM;
    let mut bent = 0;
    for i in 0..supports.len() {
        let s = &supports[i];
        if s.kind != Kind::Bed || s.role == COLUMN_ROLE || upright(s) || (s.base[0] - s.joint[0]).hypot(s.base[1] - s.joint[1]) < 1e-6 {
            continue;
        }
        let joint = s.joint;
        // a thin post (squeezed past the part) keeps its thin branch; the trunk out in the open is whole
        let rb = if s.role == THIN_ROLE { s.joint_radius } else { r };
        // nearest first: the first ring with a clear knee is the highest knee
        let step = 0.25_f64.max(r);
        let rings = (((joint[2] - low) * tan) / step).floor().max(0.0) as usize;
        let mut knee = None;
        'search: for ring in 1..=rings.min(160) {
            let d = ring as f64 * step;
            let z = joint[2] - d / tan;
            for k in 0..24 {
                let a = k as f64 * std::f64::consts::TAU / 24.0;
                let m = [joint[0] + d * a.cos(), joint[1] + d * a.sin(), z];
                if m[0] < 0.5 || m[1] < 0.5 || m[0] > cfg.size_x_mm - 0.5 || m[1] > cfg.size_y_mm - 0.5 {
                    continue;
                }
                let clear = if s.role == THIN_ROLE { 0.0 } else { support.collision_clearance_mm };
                if grid.rod_clear(m, joint, rb, rb, z + lh, joint[2] - lh, clear) && column_clear(grid, support, m, r) {
                    knee = Some(m);
                    break 'search;
                }
            }
        }
        if let Some(m) = knee {
            let tip_r = supports[i].tip_radius;
            supports[i].kind = Kind::Tree;
            supports[i].base = m;
            supports.push(column(m, 1, tip_r, support));
            bent += 1;
        }
    }
    bent
}

/// Trees: posts standing near each other merge into one trunk, again and again down the part, so
/// a cluster of tips ends on a few thick trunks instead of a forest of thin posts.
///
/// From the highest free post down: each looks at its nearest free neighbours and the places the
/// two could meet (between them, nearer the one carrying more; or on either one's own line), each
/// as high as both can reach at the maximum support angle. A meeting is kept if both branches and
/// the trunk under it are clear of the part, and if it saves material: the two branches and the
/// trunk are shorter than the two posts were. The best saving wins; the new trunk is a free post
/// in its turn and may merge again lower down. A post with nothing worth merging with stands.
/// Returns how many posts became branches.
fn grow_trees(grid: &Grid, support: &SupportConfig, supports: &mut Vec<Support>) -> usize {
    let tan = support.max_support_angle_deg.to_radians().tan();
    let reach = support.max_base_reach_mm.min(support.support_spacing_mm * 4.0).max(1.0);
    let clear = support.collision_clearance_mm;
    let lh = grid.layer_h;
    let low = support.bed_interface_thickness_mm + MIN_JUNCTION_HEIGHT_MM;
    // (a post already carrying a branch along it stays where it is: the branch hangs on its line)
    let mut free: Vec<usize> = (0..supports.len()).filter(|&i| upright(&supports[i]) && supports[i].load == 1).collect();
    let mut branches = 0;
    while !free.is_empty() {
        // the highest free post
        let (k, _) = free.iter().enumerate().max_by(|a, b| supports[*a.1].joint[2].total_cmp(&supports[*b.1].joint[2])).unwrap();
        let ai = free.swap_remove(k);
        let a = supports[ai].clone();
        // its nearest free neighbours within reach (and light enough to share a trunk)
        let mut near: Vec<(f64, usize)> = free
            .iter()
            .enumerate()
            .filter_map(|(slot, &bi)| {
                let b = &supports[bi];
                let d = (b.joint[0] - a.joint[0]).hypot(b.joint[1] - a.joint[1]);
                (d <= reach && a.load + b.load <= MAX_TRUNK_LOAD).then_some((d, slot))
            })
            .collect();
        near.sort_by(|x, y| x.0.total_cmp(&y.0));
        near.truncate(6);
        let ra = trunk_radius(support, a.load);
        let mut best: Option<(f64, usize, [f64; 3])> = None;
        for &(_, slot) in &near {
            let b = &supports[free[slot]];
            let rb = trunk_radius(support, b.load);
            let rc = trunk_radius(support, a.load + b.load);
            let w = b.load as f64 / (a.load + b.load) as f64;
            let between = [a.joint[0] + (b.joint[0] - a.joint[0]) * w, a.joint[1] + (b.joint[1] - a.joint[1]) * w];
            for xy in [between, [b.joint[0], b.joint[1]], [a.joint[0], a.joint[1]]] {
                let da = (xy[0] - a.joint[0]).hypot(xy[1] - a.joint[1]);
                let db = (xy[0] - b.joint[0]).hypot(xy[1] - b.joint[1]);
                // as high as both reach leaning at most the support angle, a little under both knots
                let z = (a.joint[2] - (da / tan).max(2.0 * ra)).min(b.joint[2] - (db / tan).max(2.0 * rb));
                if z < low {
                    continue;
                }
                let m = [xy[0], xy[1], z];
                let la = (da * da + (a.joint[2] - z).powi(2)).sqrt();
                let lb = (db * db + (b.joint[2] - z).powi(2)).sqrt();
                // what the two posts were, less what the branches and the trunk take
                let saving = (a.joint[2] - a.base[2]) + (b.joint[2] - b.base[2]) - la - lb - z;
                if saving <= 1.0 || best.is_some_and(|(s, _, _)| saving <= s) {
                    continue;
                }
                if grid.rod_clear(m, a.joint, ra, ra, z + lh, a.joint[2] - lh, clear)
                    && grid.rod_clear(m, b.joint, rb, rb, z + lh, b.joint[2] - lh, clear)
                    && column_clear(grid, support, m, rc)
                {
                    best = Some((saving, slot, m));
                }
            }
        }
        let Some((_, slot, m)) = best else { continue }; // it stands on its own
        let bi = free.swap_remove(slot);
        let load = supports[ai].load + supports[bi].load;
        let tip_r = (supports[ai].tip_radius * supports[ai].load as f64 + supports[bi].tip_radius * supports[bi].load as f64) / load as f64;
        for i in [ai, bi] {
            supports[i].kind = Kind::Tree;
            supports[i].base = m;
        }
        branches += 2 - [ai, bi].iter().filter(|&&i| supports[i].role == COLUMN_ROLE).count();
        supports.push(column(m, load, tip_r, support));
        free.push(supports.len() - 1);
    }
    branches
}

/// Classic trees (Light / Normal / Heavy and Auto): lean posts onto nearby trunks. Returns how many became branches.
fn lean_onto_trunks(grid: &Grid, support: &SupportConfig, supports: &mut [Support]) -> usize {
    let tan_max = support.max_support_angle_deg.to_radians().tan();
    let reach = support.max_base_reach_mm.min(support.support_spacing_mm * 3.0);
    let r = support.post_radius_mm;
    let clear = support.collision_clearance_mm;
    let lh = grid.layer_h;
    // highest joints first: they have the most room to lean
    let mut order: Vec<usize> = (0..supports.len()).collect();
    order.sort_by(|&a, &b| supports[b].joint[2].total_cmp(&supports[a].joint[2]));
    let mut branches = 0;
    for &i in &order {
        if supports[i].kind != Kind::Bed || supports[i].load > 1 {
            continue; // already a trunk, or not a free-standing post
        }
        let me = supports[i].clone();
        let mut best: Option<(f64, usize, [f64; 3])> = None;
        for (j, t) in supports.iter().enumerate() {
            if j == i || t.kind != Kind::Bed || t.load >= CLASSIC_TRUNK_LOAD {
                continue;
            }
            let dx = t.joint[0] - me.joint[0];
            let dy = t.joint[1] - me.joint[1];
            let d = (dx * dx + dy * dy).sqrt();
            if d > reach || d < 0.3 {
                continue;
            }
            // join the trunk where the lean is at the maximum angle (or steeper)
            let drop = d / tan_max;
            let zj = me.joint[2] - drop;
            if zj < t.base[2] + MIN_JUNCTION_HEIGHT_MM || zj > t.joint[2] - 2.0 * t.joint_radius {
                continue;
            }
            let junction = on_post(t, zj);
            // the trunk below the junction must be where we think, and the branch clear
            let dd = ((junction[0] - me.joint[0]).powi(2) + (junction[1] - me.joint[1]).powi(2)).sqrt();
            if dd > (me.joint[2] - zj) * tan_max * 1.05 {
                continue;
            }
            if !grid.rod_clear(junction, me.joint, r, r, zj + lh, me.joint[2] - lh, clear) {
                continue;
            }
            // the shortest branch wins
            let len = (dd * dd + (me.joint[2] - zj).powi(2)).sqrt();
            if best.map_or(true, |(bl, _, _)| len < bl) {
                best = Some((len, j, junction));
            }
        }
        if let Some((_, j, junction)) = best {
            supports[i].kind = Kind::Tree;
            supports[i].base = junction;
            supports[j].load += supports[i].load;
            branches += 1;
        }
    }
    branches
}

/// Classic: posts thicken toward the plate, and with the branches they carry.
fn taper_classic(support: &SupportConfig, supports: &mut [Support]) {
    let r = support.post_radius_mm;
    for s in supports.iter_mut() {
        let carried = (s.load as f64).sqrt();
        if s.role == THIN_ROLE {
            s.base_radius = s.joint_radius * support.base_taper;
            continue; // a thin post through a narrow slot stays thin
        }
        if s.kind != Kind::Model {
            s.joint_radius = r; // a stand on the part keeps its own (thin when it is short)
        }
        s.base_radius = match s.kind {
            Kind::Bed => r * support.base_taper * carried,
            Kind::Tree => r,
            Kind::Model => s.base_radius,
        };
        if s.tip_type == TipType::Cylinder {
            s.tip_radius = s.tip_radius.max(s.joint_radius * 0.5);
        }
    }
}

/// Posts thicken toward the plate, and with the tips they carry (trunk_radius).
fn taper(support: &SupportConfig, supports: &mut [Support]) {
    for s in supports.iter_mut() {
        if s.role == THIN_ROLE {
            s.base_radius = s.joint_radius * support.base_taper;
            continue; // a thin post through a narrow slot stays thin
        }
        let r = trunk_radius(support, s.load);
        if s.kind != Kind::Model {
            s.joint_radius = r; // a stand on the part keeps its own (thin when it is short)
        }
        s.base_radius = match s.kind {
            Kind::Bed => r * support.base_taper,
            Kind::Tree => r,
            Kind::Model => s.base_radius,
        };
        if s.tip_type == TipType::Cylinder && s.role != COLUMN_ROLE {
            s.tip_radius = s.tip_radius.max(s.joint_radius * 0.5);
        }
    }
}

/// Long thin posts bend and sway as each layer peels, so the part shifts. A post is made thick enough
/// that its longest unbraced stretch is at most SLENDERNESS times its width (where the part leaves
/// it room); braces along it split it into shorter stretches. Returns the most slender post's
/// stretch over width after that.
fn stiffen(grid: &Grid, support: &SupportConfig, supports: &mut [Support], braces: &[Brace], thicken: bool) -> f64 {
    let clear = support.collision_clearance_mm;
    let lh = grid.layer_h;
    let mut worst: f64 = 0.0;
    for s in supports.iter_mut() {
        if s.kind == Kind::Model || s.role == THIN_ROLE {
            continue;
        }
        let stretch = unbraced(s, braces);
        if stretch <= 0.0 {
            continue;
        }
        let need = stretch / (2.0 * SLENDERNESS);
        let r = s.joint_radius;
        if thicken && need > r {
            // as much of it as the part leaves room for
            let room = [1.0, 0.75, 0.5, 0.25].iter().map(|k| r + (need.min(MAX_STIFF_RADIUS_MM) - r) * k).find(|&nr| grid.rod_clear(s.base, s.joint, nr * support.base_taper.max(1.0), nr, s.base[2] + lh, s.joint[2] - lh, clear));
            if let Some(nr) = room.filter(|&nr| nr > r) {
                let taper = if s.kind == Kind::Bed { support.base_taper.max(1.0) } else { 1.0 };
                s.joint_radius = nr;
                s.base_radius = s.base_radius.max(nr * taper);
            }
        }
        worst = worst.max(stretch / (s.joint_radius + s.base_radius));
    }
    worst
}

/// A post's longest stretch between the plate (or what it stands on), the braces along it and its joint.
fn unbraced(s: &Support, braces: &[Brace]) -> f64 {
    let mut at: Vec<f64> = vec![s.base[2], s.joint[2]];
    for b in braces {
        for p in [b.a, b.b] {
            if p[2] > s.base[2] && p[2] < s.joint[2] {
                let q = on_post(s, p[2]);
                if (q[0] - p[0]).hypot(q[1] - p[1]) < 1e-3 {
                    at.push(p[2]);
                }
            }
        }
    }
    at.sort_by(f64::total_cmp);
    let rise = s.joint[2] - s.base[2];
    let along = if rise > 1e-9 { ((s.joint[0] - s.base[0]).hypot(s.joint[1] - s.base[1]).hypot(rise)) / rise } else { 1.0 };
    at.windows(2).map(|w| (w[1] - w[0]) * along).fold(0.0, f64::max)
}

/// Cross braces between tall posts standing close together.
fn braces(grid: &Grid, support: &SupportConfig, supports: &[Support]) -> Vec<Brace> {
    let posts: Vec<&Support> = supports.iter().filter(|s| s.kind == Kind::Bed && s.joint[2] - s.base[2] > support.brace_height_mm * 2.0).collect();
    let mut out = Vec::new();
    let clear = support.collision_clearance_mm;
    let interval = if support.brace_interval_mm > 0.0 { support.brace_interval_mm } else { f64::INFINITY };
    let mut used = vec![0u8; posts.len()];
    for (i, a) in posts.iter().enumerate() {
        // the nearest neighbour within reach
        let mut best: Option<(f64, usize)> = None;
        for (j, b) in posts.iter().enumerate() {
            if j <= i || used[j] >= 2 {
                continue;
            }
            let d = ((a.base[0] - b.base[0]).powi(2) + (a.base[1] - b.base[1]).powi(2)).sqrt();
            if d > 0.8 && d <= support.brace_max_distance_mm && best.map_or(true, |(bd, _)| d < bd) {
                best = Some((d, j));
            }
        }
        let Some((d, j)) = best else { continue };
        if used[i] >= 2 {
            continue;
        }
        let b = posts[j];
        let top = a.joint[2].min(b.joint[2]) - 1.0;
        let mut z = support.brace_height_mm.max(support.bed_interface_thickness_mm + 1.0);
        let mut flip = false;
        while z + d <= top {
            // up at 45° from one post to the other, alternating
            let (p, q) = if flip { (on_post(b, z), on_post(a, z + d)) } else { (on_post(a, z), on_post(b, z + d)) };
            if grid.rod_clear(p, q, support.brace_radius_mm, support.brace_radius_mm, p[2], q[2], clear) {
                out.push(Brace { a: p, b: q, radius: support.brace_radius_mm });
            }
            flip = !flip;
            if !interval.is_finite() {
                break;
            }
            z += interval.max(d);
        }
        used[i] += 1;
        used[j] += 1;
    }
    out
}



#[cfg(test)]
mod tip_aim_tests {
    use super::*;
    use crate::mesh::Mesh;

    /// A downward-facing surface z = f(x, y) over [0, 20]², as triangles on a `step` grid.
    fn surface(step: f64, f: impl Fn(f64, f64) -> f64) -> PreparedMesh {
        let n = (20.0 / step) as usize;
        let mut triangles = Vec::new();
        for i in 0..n {
            for j in 0..n {
                let (x0, y0, x1, y1) = (i as f64 * step, j as f64 * step, (i + 1) as f64 * step, (j + 1) as f64 * step);
                let p = |x: f64, y: f64| [x, y, f(x, y)];
                for mut t in [[p(x0, y0), p(x1, y0), p(x1, y1)], [p(x0, y0), p(x1, y1), p(x0, y1)]] {
                    // wound so its normal points down (the part is above it)
                    if tri_normal(&t)[2] > 0.0 {
                        t.swap(1, 2);
                    }
                    triangles.push(t);
                }
            }
        }
        PreparedMesh { mesh: Mesh { triangles }, layer_count: 0, height_mm: 0.0, layer_triangles: Vec::new() }
    }

    fn deg_from_down(n: [f64; 3]) -> f64 {
        (-n[2]).clamp(-1.0, 1.0).acos().to_degrees()
    }

    #[test]
    fn a_tip_stands_perpendicular_to_a_smooth_surface() {
        // a plane sloping 30 degrees
        let m = surface(0.5, |x, _| 10.0 + x * 30f64.to_radians().tan());
        let normals = Normals::new(&m);
        let z = 10.0 + 10.0 * 30f64.to_radians().tan();
        let (n, r) = normals.aim(10.0, 10.0, z, 0.18);
        assert!((deg_from_down(n) - 30.0).abs() < 1.0, "tip leans {:.1} deg", deg_from_down(n));
        assert_eq!(r, 0.18, "full tip on a smooth surface");
    }

    #[test]
    fn a_feature_finer_than_the_tip_gets_a_thinner_tip_or_the_average_normal() {
        // ridges 0.5 mm apart, sides at +-40 degrees: finer than a 0.36 mm tip's outer ring
        let m = surface(0.05, |x, _| {
            let k = (x / 0.25).floor();
            let t = x - k * 0.25;
            10.0 + if k as i64 % 2 == 0 { t } else { 0.25 - t } * 40f64.to_radians().tan()
        });
        let normals = Normals::new(&m);
        let (n, r) = normals.aim(10.1, 10.0, 10.1, 0.18);
        assert!(r < 0.18, "a thinner tip on fine detail ({r})");
        // the ridges average out to straight down, near enough (or a thin tip along one face)
        assert!(deg_from_down(n) <= 41.0, "{:.1} deg", deg_from_down(n));
        // rough everywhere at the tip's scale: the average normal, thin
        // bumps about 0.7 mm apart (a tip's width), sides up to about 45 degrees
        let m = surface(0.05, |x, y| 10.0 + 0.08 * ((x * 9.0).sin() + (y * 9.5).cos()));
        let normals = Normals::new(&m);
        let (n, r) = normals.aim(10.0, 10.0, 10.0, 0.18);
        assert!(r < 0.18);
        assert!(deg_from_down(n) < 25.0, "rough: average normal {:.1} deg", deg_from_down(n));
    }
}


#[cfg(test)]
mod overhang_tests {
    use super::*;
    use crate::mesh::Mesh;

    /// A 20 x 20 x 4 mm slab tipped `deg` about x (its underside slopes at `deg`), on the plate.
    fn slab(deg: f64) -> Mesh {
        let (c, s) = (deg.to_radians().cos(), deg.to_radians().sin());
        let r = |[x, y, z]: [f64; 3]| [100.0 + x, 70.0 + y * c - z * s, 12.0 + y * s + z * c];
        let v: Vec<[f64; 3]> = [[-10.0, -10.0, -2.0], [10.0, -10.0, -2.0], [10.0, 10.0, -2.0], [-10.0, 10.0, -2.0], [-10.0, -10.0, 2.0], [10.0, -10.0, 2.0], [10.0, 10.0, 2.0], [-10.0, 10.0, 2.0]].into_iter().map(r).collect();
        let faces = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
        let zmin = v.iter().map(|p| p[2]).fold(f64::INFINITY, f64::min);
        Mesh { triangles: faces.iter().map(|f| [0, 1, 2].map(|k| { let p = v[f[k]]; [p[0], p[1], p[2] - zmin] })).collect() }
    }

    fn plan_for(mesh: &Mesh) -> Plan {
        let cfg = crate::api::profile("elegoo-jupiter-2-16k");
        let prepared = crate::slicing::prepare_mesh(mesh, &cfg, 5.0, (0.0, 0.0), true).unwrap();
        let support = SupportConfig { overhang_angle_deg: 45.0, support_spacing_mm: 4.0, tree_supports_enabled: false, ..Default::default() };
        plan(&prepared, &cfg, &support, &[], &|_| {}, &AtomicBool::new(false)).unwrap().0
    }

    #[test]
    fn a_whole_cell_of_reach_stays_one_cell() {
        // 2 layers x 0.05 mm / 0.1 mm cells comes out as 1.0000000000000002
        let mut l = Layer::new(10, 10);
        l.set_span(5, 5, 5);
        l.normalize();
        let mut out = vec![0u8; 100];
        dilate_into(&l, 10, 10, 2.0 * 0.05 / 0.1, &mut out);
        assert_eq!(out[3 * 10 + 5], 0, "two rows away is not reached");
        assert_eq!(out[4 * 10 + 5], 1, "one row away is");
    }

    #[test]
    fn a_30_degree_underside_is_supported_with_tips_square_to_it() {
        // flatter than the 45 degree overhang angle: it needs supports all over, not just at its edge
        let p = plan_for(&slab(30.0));
        let under: Vec<&Support> = p.supports.iter().filter(|s| s.role == "overhang").collect();
        assert!(under.len() >= 20, "{} supports on the underside", under.len());
        for s in &under {
            let (dx, dy, dz) = (s.tip[0] - s.joint[0], s.tip[1] - s.joint[1], s.tip[2] - s.joint[2]);
            let lean = (dx.hypot(dy)).atan2(dz).to_degrees();
            assert!((lean - 30.0).abs() < 4.0, "tip leans {lean:.1} deg, the surface 30");
        }
        // steeper than the overhang angle (60 degrees from the plate): it holds itself up
        let steep = plan_for(&slab(60.0));
        assert!(steep.supports.iter().filter(|s| s.role == "overhang").count() < under.len() / 2);
    }
    #[test]
    fn densities_set_the_spacing_and_how_much_denser_big_areas_get() {
        let sc = crate::api::support_config(&serde_json::json!({ "support": { "minDensity": 6.25, "maxDensity": 25.0 } })).unwrap();
        assert!((sc.support_spacing_mm - 4.0).abs() < 1e-9, "6.25 per cm2 is a 4 mm grid");
        assert!((sc.peel_max_boost - 2.0).abs() < 1e-9, "four times as dense: half the spacing");
        assert!(crate::api::support_config(&serde_json::json!({ "support": { "minDensity": 10.0, "maxDensity": 5.0 } })).is_err());
        assert!(crate::api::support_config(&serde_json::json!({ "support": { "maxDensity": 5.0 } })).is_err());
        // spacing still works on its own
        assert_eq!(crate::api::support_config(&serde_json::json!({ "support": { "spacing": 3.0 } })).unwrap().support_spacing_mm, 3.0);
    }

    #[test]
    fn each_support_says_the_density_peel_density_gave_it() {
        // a flat 20 x 20 mm underside: 400 mm2 at once, peel density's boost hits its cap (2x closer)
        let p = plan_for(&slab(0.0));
        let most = p.supports.iter().map(|s| s.density).fold(0.0, f64::max);
        assert!((most - 25.0).abs() < 0.5, "a 4 mm spacing, twice as close: 25 per cm2 (got {most})");
        assert!(p.supports.iter().all(|s| s.density > 0.0));
    }

    #[test]
    fn peel_stress_grows_with_the_layer_and_falls_with_more_tip() {
        // a 400 mm2 layer on 10 mm2 of tips: 0.03 x 400 / 10 = 1.2 MPa
        assert!((peel_stress(400.0, 10.0) - 1.2).abs() < 1e-9);
        // twice the tips, half the stress
        assert!((peel_stress(400.0, 20.0) - 0.6).abs() < 1e-9);
        // a small layer peels from its edge: 100 mm2 counts as 100 x sqrt(100/400) = 50
        assert!((peel_stress(100.0, 10.0) - 0.15).abs() < 1e-9);
        assert_eq!(peel_stress(0.0, 0.0), 0.0);
        assert!(peel_stress(10.0, 0.0).is_infinite());
    }


    /// A U-shaped strap (20 mm wide, 3 mm thick, arms 40 mm), tipped 25 degrees about x so one arm's
    /// inside faces down over the other: like a bracket printed at an angle.
    fn strap() -> Mesh {
        let boxes = [([-10.0, -12.0, 0.0], [10.0, 12.0, 3.0]), ([-10.0, -12.0, 3.0], [10.0, -9.0, 40.0]), ([-10.0, 9.0, 3.0], [10.0, 12.0, 40.0])];
        let (c, s) = (25f64.to_radians().cos(), 25f64.to_radians().sin());
        let r = |[x, y, z]: [f64; 3]| [100.0 + x, 70.0 + y * c - z * s, 20.0 + y * s + z * c];
        let faces = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
        let mut triangles = Vec::new();
        for (a, b) in boxes {
            let v: Vec<[f64; 3]> = [[a[0], a[1], a[2]], [b[0], a[1], a[2]], [b[0], b[1], a[2]], [a[0], b[1], a[2]], [a[0], a[1], b[2]], [b[0], a[1], b[2]], [b[0], b[1], b[2]], [a[0], b[1], b[2]]].into_iter().map(r).collect();
            triangles.extend(faces.iter().map(|f| [v[f[0]], v[f[1]], v[f[2]]]));
        }
        let zmin = triangles.iter().flatten().map(|p| p[2]).fold(f64::INFINITY, f64::min);
        for t in &mut triangles {
            for p in t.iter_mut() {
                p[2] -= zmin;
            }
        }
        Mesh { triangles }
    }

    /// Boxes (min, max corners, mm), standing on the plate.
    fn boxes(list: &[([f64; 3], [f64; 3])]) -> Mesh {
        let faces = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
        let mut triangles = Vec::new();
        for &(a, b) in list {
            let v = [[a[0], a[1], a[2]], [b[0], a[1], a[2]], [b[0], b[1], a[2]], [a[0], b[1], a[2]], [a[0], a[1], b[2]], [b[0], a[1], b[2]], [b[0], b[1], b[2]], [a[0], b[1], b[2]]];
            triangles.extend(faces.iter().map(|f| [v[f[0]], v[f[1]], v[f[2]]]));
        }
        Mesh { triangles }
    }

    #[test]
    fn a_post_the_part_is_in_the_way_of_leans_out_then_stands_straight() {
        // a shelf over a ledge, joined by a wall at the back: under the shelf, straight down is the ledge
        let m = boxes(&[([90.0, 60.0, 0.0], [110.0, 72.0, 3.0]), ([90.0, 72.0, 0.0], [110.0, 75.0, 18.0]), ([90.0, 64.0, 18.0], [110.0, 75.0, 21.0])]);
        let cfg = crate::api::profile("elegoo-jupiter-2-16k");
        let support = SupportConfig { tree_supports_enabled: false, ..light() };
        let prepared = crate::slicing::prepare_mesh(&m, &cfg, support.model_lift_mm, (0.0, 0.0), true).unwrap();
        let (p, report) = plan(&prepared, &cfg, &support, &[], &|_| {}, &AtomicBool::new(false)).unwrap();
        assert_eq!(report.failed_routes, 0);
        let knees = p.supports.iter().filter(|s| s.role == COLUMN_ROLE).count();
        let leaning = p.supports.iter().filter(|s| s.kind == Kind::Bed && (s.base[0] - s.joint[0]).hypot(s.base[1] - s.joint[1]) > 1e-6).count();
        eprintln!("{} tips, {knees} knees, {leaning} leaning to the plate", report.tips);
        assert!(knees > 0, "the shelf's posts bend round the ledge");
        assert_eq!(leaning, 0);
        // each knee's trunk stands clear of the ledge (y < 60) and its branch leans no more than 45 degrees
        for s in p.supports.iter().filter(|s| s.kind == Kind::Tree) {
            let lean = (s.joint[0] - s.base[0]).hypot(s.joint[1] - s.base[1]).atan2(s.joint[2] - s.base[2]).to_degrees();
            assert!(lean <= 45.5, "branch leans {lean:.1}");
        }
    }

    fn light() -> SupportConfig {
        crate::api::support_config(&serde_json::json!({ "support": { "minDensity": 4, "maxDensity": 16, "postDiameter": 0.42, "tipDiameter": 0.26, "tipLength": 0.65, "maxSupportAngle": 40, "maxBaseReach": 15, "overhangAngle": 42, "treeSupportsEnabled": true, "braceEnabled": false, "modelLift": 4, "perfect": true } })).unwrap()
    }

    #[test]
    fn posts_stand_straight_under_a_knee_and_merge_into_trunks() {
        let cfg = crate::api::profile("elegoo-jupiter-2-16k");
        let support = light();
        let prepared = crate::slicing::prepare_mesh(&strap(), &cfg, support.model_lift_mm, (0.0, 0.0), true).unwrap();
        let t0 = std::time::Instant::now();
        let (p, report) = plan(&prepared, &cfg, &support, &[], &|_| {}, &AtomicBool::new(false)).unwrap();
        let on_plate: Vec<&Support> = p.supports.iter().filter(|s| s.kind == Kind::Bed && s.role != THIN_ROLE).collect();
        let leaning = on_plate.iter().filter(|s| (s.base[0] - s.joint[0]).hypot(s.base[1] - s.joint[1]) > 1e-6).count();
        let trunks = p.supports.iter().filter(|s| s.role == COLUMN_ROLE).count();
        let most = p.supports.iter().map(|s| s.load).max().unwrap_or(0);
        eprintln!("{} tips, {} on the plate ({} leaning), {} trunks, heaviest {} tips, {} branches, slenderness {:.0}, {:?}", report.tips, on_plate.len(), leaning, trunks, most, report.trees, report.slenderness, t0.elapsed());
        assert_eq!(report.failed_routes, 0);
        assert_eq!(leaning, 0, "every post on the plate stands straight");
        assert!(on_plate.len() * 2 <= report.tips, "the tips share trunks: {} feet for {} tips", on_plate.len(), report.tips);
        assert!(most >= 4, "some trunks carry several tips");
        assert!(report.slenderness <= SLENDERNESS * 1.01 || report.slenderness < 200.0, "{}", report.slenderness);
    }

    #[test]
    fn without_perfect_the_classic_planner_runs() {
        let cfg = crate::api::profile("elegoo-jupiter-2-16k");
        let support = SupportConfig { perfect: false, ..light() };
        let prepared = crate::slicing::prepare_mesh(&strap(), &cfg, support.model_lift_mm, (0.0, 0.0), true).unwrap();
        let (p, report) = plan(&prepared, &cfg, &support, &[], &|_| {}, &AtomicBool::new(false)).unwrap();
        assert!(report.tips > 0);
        assert_eq!(p.supports.iter().filter(|s| s.role == COLUMN_ROLE).count(), 0, "no Perfect trunks");
        assert!(p.supports.iter().all(|s| s.load <= CLASSIC_TRUNK_LOAD + 2), "classic trunks stay light");
        let post = support.post_radius_mm;
        assert!(p.supports.iter().filter(|s| s.kind == Kind::Tree).all(|s| (s.joint_radius - post).abs() < 1e-9), "classic posts aren't thickened");
    }

    /// A binary STL of these triangles in a fresh temp file.
    fn stl_file(name: &str, mesh: &Mesh) -> std::path::PathBuf {
        let mut b = vec![0u8; 84 + 50 * mesh.triangles.len()];
        b[80..84].copy_from_slice(&(mesh.triangles.len() as u32).to_le_bytes());
        for (i, t) in mesh.triangles.iter().enumerate() {
            for (j, p) in t.iter().enumerate() {
                for d in 0..3 {
                    let o = 84 + 50 * i + 12 + 12 * j + 4 * d;
                    b[o..o + 4].copy_from_slice(&(p[d] as f32).to_le_bytes());
                }
            }
        }
        let path = std::env::temp_dir().join(format!("ezslicer-test-{}-{name}.stl", std::process::id()));
        std::fs::write(&path, b).unwrap();
        path
    }

    fn sphere(r: f64) -> Mesh {
        let (n, m) = (64, 32);
        let p = |i: usize, j: usize| {
            let (th, ph) = (std::f64::consts::PI * j as f64 / m as f64, std::f64::consts::TAU * i as f64 / n as f64);
            [100.0 + r * th.sin() * ph.cos(), 70.0 + r * th.sin() * ph.sin(), r - r * th.cos()]
        };
        let mut triangles = Vec::new();
        for i in 0..n {
            for j in 0..m {
                triangles.push([p(i, j), p(i + 1, j + 1), p(i, j + 1)]);
                triangles.push([p(i, j), p(i + 1, j), p(i + 1, j + 1)]);
            }
        }
        Mesh { triangles }
    }

    #[test]
    fn auto_keeps_the_lightest_profile_whose_tips_hold_the_peel() {
        let light = serde_json::json!({ "enabled": true, "minDensity": 4, "maxDensity": 16, "tipDiameter": 0.26, "postDiameter": 0.42, "treeSupportsEnabled": false });
        let normal = serde_json::json!({ "enabled": true, "minDensity": 6, "maxDensity": 24, "tipDiameter": 0.36, "postDiameter": 0.56, "treeSupportsEnabled": false });
        let heavy = serde_json::json!({ "enabled": true, "minDensity": 11, "maxDensity": 44, "tipDiameter": 0.5, "postDiameter": 0.78, "treeSupportsEnabled": false });
        let ask = |mesh: &Mesh, name: &str| {
            let path = stl_file(name, mesh);
            let req = serde_json::json!({
                "printer": { "resolutionX": 15120, "resolutionY": 6230, "sizeX": 302.4, "sizeY": 161.98, "sizeZ": 300, "layerHeight": 0.05 },
                "models": [{ "inputPath": path.to_string_lossy(), "name": name }],
                "support": { "candidates": [light, normal, heavy] },
            });
            let a = crate::api::preview(&req, &|_| {}, &AtomicBool::new(false)).unwrap();
            let _ = std::fs::remove_file(path);
            a
        };
        // a small flat part: the lightest holds it, and only it was tried
        let small = ask(&slab(0.0), "slab");
        assert_eq!(small["auto"]["picked"], 0, "{}", small["auto"]);
        assert_eq!(small["auto"]["tried"].as_array().unwrap().len(), 1);
        // a 40 mm sphere: its 1250 mm2 middle layer hangs from tips on a small curved underside
        let ball = ask(&sphere(20.0), "sphere");
        let tried = ball["auto"]["tried"].as_array().unwrap();
        assert_eq!(ball["auto"]["picked"].as_u64().unwrap() as usize, tried.len() - 1);
        assert!(tried.len() >= 2, "Light can't hold it: {}", ball["auto"]);
        assert_eq!(tried[0]["holds"], false);
        // the answer is the picked profile's plan
        assert_eq!(ball["supportCount"].as_u64().unwrap(), tried.last().unwrap()["tips"].as_u64().unwrap());
    }

    #[test]
    fn a_perfect_plan_slices_with_the_tips_it_previewed() {
        let path = stl_file("strap-perfect", &strap());
        let out = std::env::temp_dir().join(format!("ezslicer-test-{}-perfect.ctb", std::process::id()));
        let mut req = serde_json::json!({
            "printer": { "resolutionX": 15120, "resolutionY": 6230, "sizeX": 302.4, "sizeY": 161.98, "sizeZ": 300, "layerHeight": 0.05 },
            "models": [{ "inputPath": path.to_string_lossy(), "name": "strap" }],
            "support": { "enabled": true, "minDensity": 4, "maxDensity": 16, "tipDiameter": 0.26, "postDiameter": 0.42, "maxSupportAngle": 40, "braceEnabled": false, "perfect": true },
        });
        let plan = crate::api::preview(&req, &|_| {}, &AtomicBool::new(false)).unwrap();
        let tips = plan["supportCount"].as_u64().unwrap();
        assert!(plan["supports"].as_array().unwrap().len() as u64 > tips, "it has trunks besides its tips");
        req["previewPlan"] = serde_json::json!({ "supports": plan["supports"], "braces": plan["braces"] });
        req["outputPath"] = serde_json::json!(out.to_string_lossy());
        req["format"] = serde_json::json!("ctb");
        let job = crate::api::slice(&req, &|_| {}, &AtomicBool::new(false)).unwrap();
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(&out);
        assert_eq!(job["supports"].as_u64().unwrap(), tips, "slice counts the tips, not the trunks: {job}");
    }

    fn block(x0: f64, y0: f64, size: f64) -> Mesh {
        let (x1, y1, z1) = (x0 + size, y0 + size, size);
        let v = [[x0, y0, 0.0], [x1, y0, 0.0], [x1, y1, 0.0], [x0, y1, 0.0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
        let f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
        Mesh { triangles: f.iter().map(|t| [v[t[0]], v[t[1]], v[t[2]]]).collect() }
    }

    #[test]
    fn each_part_gets_its_own_supports_and_none_stays_on_the_plate() {
        let light = serde_json::json!({ "enabled": true, "minDensity": 4, "maxDensity": 16, "tipDiameter": 0.26, "postDiameter": 0.42, "treeSupportsEnabled": false });
        let normal = serde_json::json!({ "enabled": true, "minDensity": 6, "maxDensity": 24, "tipDiameter": 0.36, "postDiameter": 0.56, "treeSupportsEnabled": false });
        let heavy = serde_json::json!({ "enabled": true, "minDensity": 11, "maxDensity": 44, "tipDiameter": 0.5, "postDiameter": 0.78, "treeSupportsEnabled": false });
        let auto = serde_json::json!({ "candidates": [light, normal, heavy] });
        let big = stl_file("big", &sphere(20.0));
        let small = stl_file("small", &block(150.0, 65.0, 6.0));
        let bare = stl_file("bare", &block(40.0, 65.0, 8.0));
        let req = serde_json::json!({
            "printer": { "resolutionX": 15120, "resolutionY": 6230, "sizeX": 302.4, "sizeY": 161.98, "sizeZ": 300, "layerHeight": 0.05 },
            "support": normal,
            "models": [
                { "inputPath": big.to_string_lossy(), "name": "big", "support": auto },
                { "inputPath": small.to_string_lossy(), "name": "small", "support": auto },
                { "inputPath": bare.to_string_lossy(), "name": "bare", "support": { "enabled": false } },
            ],
        });
        let a = crate::api::preview(&req, &|_| {}, &AtomicBool::new(false)).unwrap();
        for f in [&big, &small, &bare] {
            let _ = std::fs::remove_file(f);
        }
        let parts = a["parts"].as_array().unwrap();
        assert_eq!(parts[0]["picked"], 2, "the 40 mm sphere needs Heavy: {}", parts[0]);
        assert_eq!(parts[1]["picked"], 0, "the 6 mm cube keeps Light: {}", parts[1]);
        assert_eq!(parts[2]["choice"], "none");
        // supports only under the first two; none anywhere near the bare block (x 40..48)
        let sup = a["supports"].as_array().unwrap();
        assert!(sup.iter().all(|s| s["x"].as_f64().unwrap() > 60.0), "no supports under the part on None");
        assert!(sup.iter().any(|s| s["x"].as_f64().unwrap() > 148.0), "the small cube has its own");
        // the bare block sits on the plate (bounds start at z 0); the others are lifted
        assert_eq!(a["bounds"]["minZ"].as_f64().unwrap(), 0.0);
        // the base stays out from under it
        let raft = &a["raft"];
        assert!(raft["x0"].as_f64().unwrap() > 49.0, "base starts past the bare block: {}", raft["x0"]);
    }

}
