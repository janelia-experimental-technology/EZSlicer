//! Meshes into layers (Python: resin_slicer/slicing.py). Each layer is cut at its middle height;
//! a pixel is on when its center is inside the solid (nonzero winding, so overlapping parts
//! fill their union). Same pixels as the Python engine.

use crate::config::PrintConfig;
use crate::error::{EngineError, Result};
use crate::layer::Layer;
use crate::mesh::{Mesh, Triangle};

#[derive(Clone, Debug)]
pub struct PreparedMesh {
    pub mesh: Mesh,
    pub layer_count: usize,
    pub height_mm: f64,
    /// for each layer, the triangles (indices into mesh.triangles) that cross its middle
    pub layer_triangles: Vec<Vec<u32>>,
}

/// Place the mesh on the plate (Python: prepare_mesh). With `preserve`, the parts are already
/// where they print (Hangar sends them so); otherwise it's centered or put at the corner.
pub fn prepare_mesh(mesh: &Mesh, config: &PrintConfig, z_offset_mm: f64, xy_offset_mm: (f64, f64), preserve: bool) -> Result<PreparedMesh> {
    let b = mesh.bounds()?;
    if b.width() <= 0.0 || b.depth() <= 0.0 || b.height() <= 0.0 {
        return Err(EngineError::mesh("mesh bounds are degenerate"));
    }
    if preserve {
        let (min_x, max_x) = (b.min[0] + xy_offset_mm.0, b.max[0] + xy_offset_mm.0);
        let (min_y, max_y) = (b.min[1] + xy_offset_mm.1, b.max[1] + xy_offset_mm.1);
        if min_x < 0.0 || min_y < 0.0 || max_x > config.size_x_mm || max_y > config.size_y_mm {
            return Err(EngineError::config(format!(
                "mesh footprint spans {min_x:.2},{min_y:.2} to {max_x:.2},{max_y:.2}mm, outside build area {:.2}x{:.2}mm",
                config.size_x_mm, config.size_y_mm
            )));
        }
    } else if b.width() > config.size_x_mm || b.depth() > config.size_y_mm {
        return Err(EngineError::config(format!(
            "mesh footprint {:.2}x{:.2}mm exceeds build area {:.2}x{:.2}mm",
            b.width(),
            b.depth(),
            config.size_x_mm,
            config.size_y_mm
        )));
    }
    if z_offset_mm < 0.0 {
        return Err(EngineError::config("Z offset cannot be negative"));
    }
    let final_min_z = if preserve { b.min[2] + z_offset_mm } else { z_offset_mm };
    let final_max_z = if preserve { b.max[2] + z_offset_mm } else { b.height() + z_offset_mm };
    if final_min_z < -1e-9 {
        return Err(EngineError::config("mesh cannot extend below the build plate"));
    }
    if final_max_z > config.size_z_mm {
        return Err(EngineError::config(format!(
            "mesh height {:.2}mm plus {z_offset_mm:.2}mm lift exceeds build height {:.2}mm",
            b.height(),
            config.size_z_mm
        )));
    }
    let (ox, oy) = if preserve {
        xy_offset_mm
    } else if config.center_model {
        ((config.size_x_mm - b.width()) / 2.0 - b.min[0] + xy_offset_mm.0, (config.size_y_mm - b.depth()) / 2.0 - b.min[1] + xy_offset_mm.1)
    } else {
        (-b.min[0] + xy_offset_mm.0, -b.min[1] + xy_offset_mm.1)
    };
    let oz = if preserve { z_offset_mm } else { z_offset_mm - b.min[2] };
    let placed = mesh.translated([ox, oy, oz]);
    let layer_count = config.layer_count_for_height(final_max_z);
    let layer_triangles = build_layer_index(&placed, config, layer_count);
    Ok(PreparedMesh { mesh: placed, layer_count, height_mm: final_max_z, layer_triangles })
}

fn build_layer_index(mesh: &Mesh, config: &PrintConfig, layer_count: usize) -> Vec<Vec<u32>> {
    let mut buckets: Vec<Vec<u32>> = vec![Vec::new(); layer_count];
    let h = config.layer_height_mm;
    for (i, t) in mesh.triangles.iter().enumerate() {
        let min_z = t[0][2].min(t[1][2]).min(t[2][2]);
        let max_z = t[0][2].max(t[1][2]).max(t[2][2]);
        if max_z <= min_z {
            continue;
        }
        let first = ((min_z / h - 0.5).ceil() as i64).max(0);
        let last = (((max_z / h - 0.5).ceil() as i64) - 1).min(layer_count as i64 - 1);
        for l in first..=last {
            buckets[l as usize].push(i as u32);
        }
    }
    buckets
}

type Seg = ((f64, f64), (f64, f64));

fn edge_point(a: &[f64; 3], b: &[f64; 3], z: f64) -> Option<(f64, f64)> {
    let (az, bz) = (a[2], b[2]);
    if az == bz {
        return None;
    }
    if (az <= z && z < bz) || (bz <= z && z < az) {
        let t = (z - az) / (bz - az);
        return Some((a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])));
    }
    None
}

/// The cut through the triangles at height z, each segment oriented by the triangle's winding.
fn segments(triangles: impl Iterator<Item = Triangle>, z: f64, out: &mut Vec<Seg>) {
    for tri in triangles {
        let below = [tri[0][2] <= z, tri[1][2] <= z, tri[2][2] <= z];
        let n = below.iter().filter(|&&b| b).count();
        if n == 0 || n == 3 {
            continue;
        }
        let (lone, lone_below) = if n == 1 { (below.iter().position(|&b| b).unwrap(), true) } else { (below.iter().position(|&b| !b).unwrap(), false) };
        let pred = (lone + 2) % 3;
        let succ = (lone + 1) % 3;
        let (Some(pp), Some(ps)) = (edge_point(&tri[lone], &tri[pred], z), edge_point(&tri[lone], &tri[succ], z)) else { continue };
        let seg = if lone_below { (pp, ps) } else { (ps, pp) };
        let (dx, dy) = (seg.0 .0 - seg.1 .0, seg.0 .1 - seg.1 .1);
        if dx * dx + dy * dy > 1e-16 {
            out.push(seg);
        }
    }
}

/// Layer `index` of the prepared mesh.
pub fn render_layer(prepared: &PreparedMesh, config: &PrintConfig, index: usize) -> Layer {
    let z = (index as f64 + 0.5) * config.layer_height_mm;
    let mut segs = Vec::new();
    segments(prepared.layer_triangles[index].iter().map(|&i| prepared.mesh.triangles[i as usize]), z, &mut segs);
    rasterize(&segs, config)
}

/// Any mesh cut at z (no layer index; used for small analysis layers).
pub fn render_mesh_at(mesh: &Mesh, config: &PrintConfig, z: f64) -> Layer {
    let mut segs = Vec::new();
    segments(mesh.triangles.iter().copied(), z, &mut segs);
    rasterize(&segs, config)
}

fn rasterize(segs: &[Seg], config: &PrintConfig) -> Layer {
    let (w, h) = (config.resolution_x, config.resolution_y);
    let (px, py) = (config.pixel_size_x_mm(), config.pixel_size_y_mm());
    let mut layer = Layer::new(w, h);
    if segs.is_empty() {
        return layer;
    }
    // (row, x, winding sign) for every row center a segment crosses
    let mut crossings: Vec<(u32, f64, i8)> = Vec::with_capacity(segs.len() * 2);
    for &((x1, y1), (x2, y2)) in segs {
        if y1 == y2 {
            continue;
        }
        let (ymin, ymax) = (y1.min(y2), y1.max(y2));
        if ymax <= 0.0 || ymin >= config.size_y_mm {
            continue;
        }
        let first = ((ymin / py - 0.5).floor() as i64).max(0);
        let last = ((ymax / py - 0.5).ceil() as i64).min(h as i64 - 1);
        let sign: i8 = if y2 > y1 { 1 } else { -1 };
        for row in first..=last {
            let ym = (row as f64 + 0.5) * py;
            if ymin <= ym && ym < ymax {
                let t = (ym - y1) / (y2 - y1);
                crossings.push((row as u32, x1 + t * (x2 - x1), sign));
            }
        }
    }
    crossings.sort_unstable_by(|a, b| a.0.cmp(&b.0).then(a.1.total_cmp(&b.1)));
    let mut i = 0;
    while i < crossings.len() {
        let row = crossings[i].0;
        let mut winding = 0i32;
        let mut start = 0.0f64;
        while i < crossings.len() && crossings[i].0 == row {
            let (_, x, s) = crossings[i];
            let was_outside = winding == 0;
            winding += s as i32;
            if was_outside && winding != 0 {
                start = x;
            } else if !was_outside && winding == 0 {
                let left = start.max(0.0);
                let right = x.min(config.size_x_mm);
                if right > left {
                    let x0 = (left / px - 0.5).ceil() as i64;
                    let x1 = (right / px - 0.5).floor() as i64;
                    layer.set_span(row as i64, x0, x1);
                }
            }
            i += 1;
        }
    }
    layer.normalize();
    layer
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mesh::cube_mesh;

    #[test]
    fn cube_fills_its_square() {
        let cfg = PrintConfig { resolution_x: 160, resolution_y: 90, size_x_mm: 80.0, size_y_mm: 45.0, size_z_mm: 80.0, ..Default::default() };
        let p = prepare_mesh(&cube_mesh(10.0), &cfg, 0.0, (0.0, 0.0), false).unwrap();
        assert_eq!(p.layer_count, 200);
        let l = render_layer(&p, &cfg, 100);
        // 10 mm at 0.5 mm pixels = 20 x 20
        assert_eq!(l.count_on(), 400);
    }
}
