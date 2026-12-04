//! Hollowing: a shell of a set thickness, an infill lattice inside it (gyroid), and drain holes.
//!
//! The part is cut into layers on a 0.1 mm analysis grid (as the support planner does). A cell of a
//! layer is *inside* when it is further than the wall from the layer's outline, and it is inside in
//! every layer within a wall's thickness above and below too: that leaves the wall all round,
//! top and bottom included. The inside is emptied, except where the infill keeps material.
//!
//! **Gyroid infill**: sin x cos y + sin y cos z + sin z cos x = 0, a single connected surface with
//! no flat overhangs, so it prints without supports at any angle, holds the shell's inner ceilings
//! up, and lets resin flow through to drain. A cell is kept within `infill_wall / 2` of the surface:
//! |f| < π · infill_wall / cell (|∇f| is about 2π / cell).
//!
//! **Drain holes**: each closed cavity gets holes at its lowest layer (nearest the plate: the first
//! printed, and where resin pools as the part lifts out), straight down through the bottom wall to
//! the outside: one to let resin out, and a second as far from it as the cavity's floor allows, to
//! let air in (without it the cavity is a suction cup on every peel). A hole is only made where the
//! column under it reaches the outside within the wall's thickness plus 3 mm.

use crate::config::PrintConfig;
use crate::error::{EngineError, Result};
use crate::layer::Layer;
use crate::slicing::{render_layer, PreparedMesh};
use rayon::prelude::*;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};

pub const CELL_MM: f64 = 0.1;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Infill {
    None,
    Gyroid,
}

#[derive(Clone, Debug)]
pub struct HollowConfig {
    pub enabled: bool,
    /// the shell's thickness, mm
    pub wall_mm: f64,
    pub infill: Infill,
    /// the gyroid's cell (its period), mm
    pub infill_cell_mm: f64,
    /// how thick the gyroid's walls are, mm
    pub infill_wall_mm: f64,
    pub drain_holes: bool,
    pub drain_diameter_mm: f64,
}

impl Default for HollowConfig {
    fn default() -> Self {
        HollowConfig { enabled: false, wall_mm: 2.0, infill: Infill::Gyroid, infill_cell_mm: 8.0, infill_wall_mm: 0.8, drain_holes: true, drain_diameter_mm: 3.0 }
    }
}

impl HollowConfig {
    pub fn from_json(v: Option<&Value>) -> Result<HollowConfig> {
        let d = HollowConfig::default();
        let Some(v) = v.filter(|v| v.is_object()) else { return Ok(d) };
        let f = |k: &str, def: f64| -> Result<f64> {
            match v.get(k) {
                None | Some(Value::Null) => Ok(def),
                Some(x) => x.as_f64().ok_or_else(|| EngineError::invalid(format!("hollow.{k} must be a number"))),
            }
        };
        let b = |k: &str, def: bool| v.get(k).and_then(|x| x.as_bool()).unwrap_or(def);
        let infill = match v.get("infill").and_then(|x| x.as_str()).unwrap_or("gyroid") {
            "none" => Infill::None,
            "gyroid" => Infill::Gyroid,
            other => return Err(EngineError::config(format!("hollow.infill must be none or gyroid (not {other:?})"))),
        };
        let c = HollowConfig {
            enabled: b("enabled", false),
            wall_mm: f("wallThickness", d.wall_mm)?,
            infill,
            infill_cell_mm: f("infillCell", d.infill_cell_mm)?,
            infill_wall_mm: f("infillWall", d.infill_wall_mm)?,
            drain_holes: b("drainHoles", d.drain_holes),
            drain_diameter_mm: f("drainDiameter", d.drain_diameter_mm)?,
        };
        let ok = |t: bool, m: &str| if t { Ok(()) } else { Err(EngineError::config(m)) };
        ok(c.wall_mm >= 0.3 && c.wall_mm <= 20.0, "hollow.wallThickness must be between 0.3 and 20 mm")?;
        ok(c.infill_cell_mm >= 1.0 && c.infill_cell_mm <= 50.0, "hollow.infillCell must be between 1 and 50 mm")?;
        ok(c.infill_wall_mm >= 0.2 && c.infill_wall_mm < c.infill_cell_mm / 2.0, "hollow.infillWall must be at least 0.2 mm and under half the cell")?;
        ok(c.drain_diameter_mm >= 0.5 && c.drain_diameter_mm <= 10.0, "hollow.drainDiameter must be between 0.5 and 10 mm")?;
        Ok(c)
    }
}

#[derive(Clone, Debug)]
pub struct Hole {
    pub x: f64,
    pub y: f64,
    /// from the cavity's floor (top) down to where it comes out (bottom), mm
    pub z_top: f64,
    pub z_bottom: f64,
    pub radius: f64,
}

/// What hollowing takes out of each layer, on the analysis grid.
#[derive(Clone, Debug)]
pub struct HollowPlan {
    x0: f64,
    y0: f64,
    h: usize,
    /// per print layer: the cells to empty (inside, less the infill, plus the drain holes)
    remove: Vec<Layer>,
    pub holes: Vec<Hole>,
    pub cavities: usize,
    pub removed_mm3: f64,
    pub wall_mm: f64,
}

/// A layer's cells as bits, row by row.
#[derive(Clone)]
struct Bits {
    words: Vec<u64>,
}

impl Bits {
    fn new(n: usize) -> Bits {
        Bits { words: vec![0; n.div_ceil(64)] }
    }
    fn set(&mut self, i: usize) {
        self.words[i / 64] |= 1 << (i % 64);
    }
    fn get(&self, i: usize) -> bool {
        self.words[i / 64] >> (i % 64) & 1 == 1
    }
    fn any(&self) -> bool {
        self.words.iter().any(|&w| w != 0)
    }
}

pub fn plan(prepared: &PreparedMesh, cfg: &PrintConfig, hc: &HollowConfig, progress: &(dyn Fn(String) + Sync), cancel: &AtomicBool) -> Result<Option<HollowPlan>> {
    if !hc.enabled || prepared.layer_count == 0 {
        return Ok(None);
    }
    progress("hollowing: cutting the part into analysis layers".into());
    let b = prepared.mesh.bounds()?;
    let pad = 1.0;
    let x0 = (b.min[0] - pad).max(0.0);
    let y0 = (b.min[1] - pad).max(0.0);
    let x1 = (b.max[0] + pad).min(cfg.size_x_mm);
    let y1 = (b.max[1] + pad).min(cfg.size_y_mm);
    let w = ((x1 - x0) / CELL_MM).ceil().max(1.0) as usize;
    let h = ((y1 - y0) / CELL_MM).ceil().max(1.0) as usize;
    let shifted = PreparedMesh { mesh: prepared.mesh.translated([-x0, -y0, 0.0]), layer_count: prepared.layer_count, height_mm: prepared.height_mm, layer_triangles: prepared.layer_triangles.clone() };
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
    let n = prepared.layer_count;
    let lh = cfg.layer_height_mm;
    let cells = w * h;
    // 1. each layer's part, and what's further than the wall from its outline
    let (part, flat_in): (Vec<Bits>, Vec<Bits>) = (0..n)
        .into_par_iter()
        .map(|i| {
            let mut l = render_layer(&shifted, &grid_cfg, i);
            l.normalize();
            let mut solid = vec![false; cells];
            let mut bits = Bits::new(cells);
            for y in 0..h {
                for &(a, b) in l.row(y) {
                    for x in a as usize..(b as usize).min(w) {
                        solid[y * w + x] = true;
                        bits.set(y * w + x);
                    }
                }
            }
            let mut inside = Bits::new(cells);
            if bits.any() {
                let d = crate::supports::base::distance_to_outside(&solid, w, h);
                let keep = (hc.wall_mm + CELL_MM * 0.5) as f32;
                for (k, &v) in d.iter().enumerate() {
                    if v > keep {
                        inside.set(k);
                    }
                }
            }
            (bits, inside)
        })
        .unzip();
    if cancel.load(Ordering::Relaxed) {
        return Err(EngineError::canceled());
    }
    // 2. inside in every layer within a wall's thickness above and below too: the top and bottom walls
    let kz = (hc.wall_mm / lh).ceil() as usize;
    let words = cells.div_ceil(64);
    let inside: Vec<Bits> = (0..n)
        .into_par_iter()
        .map(|i| {
            let mut out = Bits { words: vec![u64::MAX; words] };
            if i < kz || i + kz >= n {
                return Bits::new(cells);
            }
            for j in i - kz..=i + kz {
                for (o, &v) in out.words.iter_mut().zip(&flat_in[j].words) {
                    *o &= v;
                }
            }
            out
        })
        .collect();
    progress("hollowing: finding the cavities".into());
    // 3. cavities: each layer's patches of inside, joined to the ones they overlap in the layer below
    let mut parent: Vec<usize> = Vec::new();
    let mut lowest: Vec<(usize, Vec<usize>)> = Vec::new(); // per root: its lowest layer and that layer's cells
    fn root(parent: &mut [usize], mut a: usize) -> usize {
        while parent[a] != a {
            parent[a] = parent[parent[a]];
            a = parent[a];
        }
        a
    }
    let mut below_label: Vec<u32> = vec![u32::MAX; cells];
    for i in 0..n {
        let mut label: Vec<u32> = vec![u32::MAX; cells];
        if !inside[i].any() {
            below_label = label;
            continue;
        }
        for start in 0..cells {
            if !inside[i].get(start) || label[start] != u32::MAX {
                continue;
            }
            let id = parent.len();
            parent.push(id);
            lowest.push((i, Vec::new()));
            let mut stack = vec![start];
            label[start] = id as u32;
            let mut members = Vec::new();
            while let Some(c) = stack.pop() {
                members.push(c);
                let (x, y) = (c % w, c / w);
                let mut try_push = |nb: usize, label: &mut Vec<u32>| {
                    if inside[i].get(nb) && label[nb] == u32::MAX {
                        label[nb] = id as u32;
                        stack.push(nb);
                    }
                };
                if x > 0 { try_push(c - 1, &mut label); }
                if x + 1 < w { try_push(c + 1, &mut label); }
                if y > 0 { try_push(c - w, &mut label); }
                if y + 1 < h { try_push(c + w, &mut label); }
            }
            // joined to what it overlaps below; else it starts a cavity here (its floor)
            let mut joined = false;
            for &c in &members {
                let b = below_label[c];
                if b != u32::MAX {
                    let (ra, rb) = (root(&mut parent, id), root(&mut parent, b as usize));
                    if ra != rb {
                        // keep the lower floor
                        let (keep, gone) = if lowest[rb].0 <= lowest[ra].0 { (rb, ra) } else { (ra, rb) };
                        if lowest[gone].0 == lowest[keep].0 {
                            let moved = std::mem::take(&mut lowest[gone].1);
                            lowest[keep].1.extend(moved);
                        }
                        parent[gone] = keep;
                    }
                    joined = true;
                }
            }
            if !joined {
                lowest[id].1 = members;
            }
        }
        below_label = label;
        if cancel.load(Ordering::Relaxed) {
            return Err(EngineError::canceled());
        }
    }
    let roots: Vec<usize> = (0..parent.len()).filter(|&a| root(&mut parent, a) == a && !lowest[a].1.is_empty()).collect();
    // 4. drain holes under each cavity's floor
    let r_cells = (hc.drain_diameter_mm / 2.0 / CELL_MM).max(1.0);
    let reach = ((hc.wall_mm + 3.0) / lh).ceil() as usize;
    let mut holes = Vec::new();
    let mut hole_cols: Vec<(usize, usize, f64, f64)> = Vec::new(); // from layer, down to layer, x cell, y cell
    if hc.drain_holes {
        // a hole's whole width inside the cavity at a layer (its middle and eight points round its edge)
        let fits = |layer: usize, cx: f64, cy: f64| -> bool {
            (0..9).all(|k| {
                let (dx, dy) = if k == 0 { (0.0, 0.0) } else {
                    let a = (k - 1) as f64 * std::f64::consts::TAU / 8.0;
                    (r_cells * a.cos(), r_cells * a.sin())
                };
                let (x, y) = (cx + dx, cy + dy);
                x >= 0.0 && y >= 0.0 && (x as usize) < w && (y as usize) < h && inside[layer].get(y as usize * w + x as usize)
            })
        };
        // where the column under a point comes out of the part, going down from `from`: the first layer
        // with no part there (within the cavity's own depth there plus the wall and 3 mm)
        let exit = |from: usize, limit: usize, c: usize| -> Option<usize> {
            let mut j = from;
            for _ in 0..=limit {
                if j == 0 {
                    return Some(0);
                }
                j -= 1;
                if !part[j].get(c) {
                    return Some(j);
                }
            }
            None
        };
        // up the cavity from its floor, at most this far, to find room for a hole
        let climb = ((hc.drain_diameter_mm * 3.0 + hc.wall_mm) / lh).ceil() as usize;
        for &rt in &roots {
            let (floor_layer, floor) = (lowest[rt].0, &lowest[rt].1);
            let (sx, sy) = floor.iter().fold((0.0, 0.0), |(a, b), &c| (a + (c % w) as f64, b + (c / w) as f64));
            let (cx, cy) = (sx / floor.len() as f64 + 0.5, sy / floor.len() as f64 + 0.5);
            // the drain: under the floor's middle, from the lowest layer a hole fits in
            let Some(start) = (floor_layer..(floor_layer + climb).min(n)).find(|&i| fits(i, cx, cy)) else { continue };
            let limit = (start - floor_layer) + reach;
            let c1 = cy as usize * w + cx as usize;
            let Some(e1) = exit(start, limit, c1) else { continue };
            let mut picks = vec![(cx, cy, start, e1)];
            // the vent: as far from the drain as a hole fits and comes out, at the drain's height or, in
            // a bowl too narrow there (a sphere's bottom), a little further up
            'vent: for at in start..(start + climb).min(n) {
                let mut cands: Vec<usize> = (0..cells).step_by(7).filter(|&c| inside[at].get(c)).collect();
                cands.sort_by(|&a, &b| {
                    let d = |c: usize| ((c % w) as f64 + 0.5 - cx).powi(2) + ((c / w) as f64 + 0.5 - cy).powi(2);
                    d(b).total_cmp(&d(a))
                });
                for c in cands {
                    let (vx, vy) = ((c % w) as f64 + 0.5, (c / w) as f64 + 0.5);
                    if (vx - cx).hypot(vy - cy) < 4.0 * r_cells {
                        break;
                    }
                    if fits(at, vx, vy) {
                        if let Some(e) = exit(at, (at - floor_layer) + reach, c) {
                            picks.push((vx, vy, at, e));
                            break 'vent;
                        }
                    }
                }
            }
            for (x, y, top, bottom) in picks {
                holes.push(Hole { x: x0 + x * CELL_MM, y: y0 + y * CELL_MM, z_top: (top as f64 + 1.0) * lh, z_bottom: bottom as f64 * lh, radius: r_cells * CELL_MM });
                hole_cols.push((top, bottom, x, y));
            }
        }
    }
    progress("hollowing: shell, infill and drain holes".into());
    // 5. what to empty in each layer: the inside less the infill, and the holes
    let gyroid_keep = |x: f64, y: f64, z: f64| -> bool {
        let k = std::f64::consts::TAU / hc.infill_cell_mm;
        let (a, b, c) = (x * k, y * k, z * k);
        let f = a.sin() * b.cos() + b.sin() * c.cos() + c.sin() * a.cos();
        f.abs() < std::f64::consts::PI * hc.infill_wall_mm / hc.infill_cell_mm
    };
    let remove: Vec<Layer> = (0..n)
        .into_par_iter()
        .map(|i| {
            let mut l = Layer::new(w as u32, h as u32);
            let z = (i as f64 + 0.5) * lh;
            for y in 0..h {
                let ymm = y0 + (y as f64 + 0.5) * CELL_MM;
                let mut start: Option<usize> = None;
                for x in 0..=w {
                    let empty = x < w && inside[i].get(y * w + x) && !(hc.infill == Infill::Gyroid && gyroid_keep(x0 + (x as f64 + 0.5) * CELL_MM, ymm, z));
                    match (empty, start) {
                        (true, None) => start = Some(x),
                        (false, Some(s)) => {
                            l.set_span(y as i64, s as i64, x as i64 - 1);
                            start = None;
                        }
                        _ => {}
                    }
                }
            }
            for &(top, bottom, cx, cy) in &hole_cols {
                if i <= top && i >= bottom {
                    l.add_ellipse(cx, cy, r_cells, r_cells);
                }
            }
            l.normalize();
            l
        })
        .collect();
    let removed_cells: u64 = remove.iter().zip(&part).map(|(r, p)| {
        // only what was part (a hole's disk reaches past the part's edge)
        let mut n = 0u64;
        for y in 0..h {
            for &(a, b) in r.row(y) {
                for x in a as usize..(b as usize).min(w) {
                    if p.get(y * w + x) {
                        n += 1;
                    }
                }
            }
        }
        n
    }).sum();
    Ok(Some(HollowPlan {
        x0,
        y0,
        h,
        remove,
        holes,
        cavities: roots.len(),
        removed_mm3: removed_cells as f64 * CELL_MM * CELL_MM * lh,
        wall_mm: hc.wall_mm,
    }))
}

impl HollowPlan {
    /// Whether a point (mm) is in a drain hole, `margin` mm wide around it: a support's tip there
    /// would have nothing to hold.
    pub fn in_hole(&self, x: f64, y: f64, z: f64, margin: f64) -> bool {
        self.holes.iter().any(|h| z >= h.z_bottom - margin && z <= h.z_top + margin && (x - h.x).hypot(y - h.y) <= h.radius + margin)
    }

    /// Empty this print layer where hollowing says (the grid's cells onto the printer's pixels).
    pub fn cut(&self, layer: &mut Layer, cfg: &PrintConfig, index: usize) {
        let Some(rem) = self.remove.get(index) else { return };
        if rem.is_empty() {
            return;
        }
        let (px, py) = (cfg.pixel_size_x_mm(), cfg.pixel_size_y_mm());
        let mut cut = Layer::new(layer.width, layer.height);
        for gy in 0..self.h {
            let spans = rem.row(gy);
            if spans.is_empty() {
                continue;
            }
            let (ya, yb) = (self.y0 + gy as f64 * CELL_MM, self.y0 + (gy as f64 + 1.0) * CELL_MM);
            let (ra, rb) = ((ya / py - 0.5).ceil() as i64, (yb / py - 0.5).ceil() as i64 - 1);
            for &(a, b) in spans {
                let (xa, xb) = (self.x0 + a as f64 * CELL_MM, self.x0 + b as f64 * CELL_MM);
                let (ca, cb) = ((xa / px - 0.5).ceil() as i64, (xb / px - 0.5).ceil() as i64 - 1);
                for row in ra..=rb {
                    cut.set_span(row, ca, cb);
                }
            }
        }
        cut.normalize();
        layer.normalize();
        layer.subtract(&cut);
    }

    pub fn json(&self) -> Value {
        let r3 = |v: f64| (v * 1000.0).round() / 1000.0;
        json!({
            "cavities": self.cavities,
            "removedMm3": r3(self.removed_mm3),
            "wallThickness": self.wall_mm,
            "holes": self.holes.iter().map(|h| json!({ "x": r3(h.x), "y": r3(h.y), "zTop": r3(h.z_top), "zBottom": r3(h.z_bottom), "radius": r3(h.radius) })).collect::<Vec<_>>(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mesh::Mesh;

    fn cube(size: f64) -> Mesh {
        let (x0, y0, x1, y1, z1) = (100.0, 60.0, 100.0 + size, 60.0 + size, size);
        let v = [[x0, y0, 0.0], [x1, y0, 0.0], [x1, y1, 0.0], [x0, y1, 0.0], [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
        let f = [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]];
        Mesh { triangles: f.iter().map(|t| [v[t[0]], v[t[1]], v[t[2]]]).collect() }
    }

    fn hollowed(hc: &HollowConfig) -> (PrintConfig, PreparedMesh, Option<HollowPlan>) {
        let cfg = crate::api::profile("elegoo-jupiter-2-16k");
        let prepared = crate::slicing::prepare_mesh(&cube(20.0), &cfg, 5.0, (0.0, 0.0), true).unwrap();
        let plan = plan(&prepared, &cfg, hc, &|_| {}, &AtomicBool::new(false)).unwrap();
        (cfg, prepared, plan)
    }

    fn layer(cfg: &PrintConfig, prepared: &PreparedMesh, plan: &HollowPlan, z: f64) -> Layer {
        let i = (z / cfg.layer_height_mm) as usize;
        let mut l = render_layer(prepared, cfg, i);
        l.normalize();
        plan.cut(&mut l, cfg, i);
        l.normalize();
        l
    }

    fn on(l: &Layer, cfg: &PrintConfig, x: f64, y: f64) -> bool {
        let row = (y / cfg.pixel_size_y_mm() - 0.5).round() as usize;
        let px = (x / cfg.pixel_size_x_mm()) as u32;
        l.row(row).iter().any(|&(a, b)| a <= px && px < b)
    }

    #[test]
    fn a_shell_with_a_gyroid_inside_and_drain_holes_through_the_floor() {
        let hc = HollowConfig { enabled: true, ..Default::default() };
        let (cfg, prepared, plan) = hollowed(&hc);
        let plan = plan.expect("hollowed");
        assert_eq!(plan.cavities, 1);
        // the middle (z 15: 10 mm up the cube): the wall is kept, the inside mostly empty, the gyroid there
        let mid = layer(&cfg, &prepared, &plan, 15.0);
        assert!(on(&mid, &cfg, 101.0, 70.0), "the wall, 1 mm in");
        let inside: Vec<bool> = (0..120).map(|k| on(&mid, &cfg, 103.0 + k as f64 * 0.1, 70.3)).collect();
        let kept = inside.iter().filter(|&&b| b).count();
        assert!(kept > 0 && kept < 60, "gyroid walls cross the inside, the rest is empty ({kept} of 120)");
        // the floor and the roof are kept (2 mm)
        assert!(on(&layer(&cfg, &prepared, &plan, 6.0), &cfg, 105.0, 63.5), "floor");
        assert!(on(&layer(&cfg, &prepared, &plan, 24.0), &cfg, 105.0, 63.5), "roof");
        // two holes (a drain and a vent, apart), down through the floor to the part's bottom
        assert_eq!(plan.holes.len(), 2);
        let (a, b) = (&plan.holes[0], &plan.holes[1]);
        assert!((a.x - b.x).hypot(a.y - b.y) > 4.0 * a.radius);
        for h in &plan.holes {
            assert!(h.z_bottom <= 5.0 + 1e-9 && h.z_top > 6.9, "{h:?}");
            // its whole width on the floor: at least a wall plus its radius in from the cube's sides
            assert!(h.x - h.radius >= 100.0 + hc.wall_mm - 0.15 && h.y - h.radius >= 60.0 + hc.wall_mm - 0.15, "{h:?}");
            assert!(!on(&layer(&cfg, &prepared, &plan, 6.0), &cfg, h.x, h.y), "the floor is open at the hole");
        }
        // about half the cube's 8 cm3 is gone: the inside (16^3 = 4.1 cm3) less the gyroid
        assert!(plan.removed_mm3 > 2500.0 && plan.removed_mm3 < 4096.0, "{}", plan.removed_mm3);
    }

    #[test]
    fn without_infill_more_goes_and_off_is_off() {
        let (_, _, gyroid) = hollowed(&HollowConfig { enabled: true, ..Default::default() });
        let (_, _, empty) = hollowed(&HollowConfig { enabled: true, infill: Infill::None, ..Default::default() });
        assert!(empty.unwrap().removed_mm3 > gyroid.unwrap().removed_mm3);
        let (_, _, off) = hollowed(&HollowConfig::default());
        assert!(off.is_none());
        // no holes when asked for none
        let (_, _, closed) = hollowed(&HollowConfig { enabled: true, drain_holes: false, ..Default::default() });
        assert!(closed.unwrap().holes.is_empty());
    }

    #[test]
    fn settings_are_checked() {
        assert!(HollowConfig::from_json(Some(&json!({ "enabled": true, "wallThickness": 0.1 }))).is_err());
        assert!(HollowConfig::from_json(Some(&json!({ "infill": "cubic" }))).is_err());
        assert!(HollowConfig::from_json(Some(&json!({ "infillCell": 4, "infillWall": 3 }))).is_err());
        let c = HollowConfig::from_json(Some(&json!({ "enabled": true, "wallThickness": 1.5, "infill": "none" }))).unwrap();
        assert!(c.enabled && c.wall_mm == 1.5 && c.infill == Infill::None);
        assert!(!HollowConfig::from_json(None).unwrap().enabled);
    }
}
