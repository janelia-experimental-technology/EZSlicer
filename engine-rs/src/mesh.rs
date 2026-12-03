//! Triangle meshes: STL (binary and ASCII) and OBJ (Python: resin_slicer/mesh.py), and the
//! per-model transform (transform.py: rotate X, then Y, then Z about the origin, scale, translate).

use crate::error::{EngineError, Result};
use std::path::Path;

pub type P3 = [f64; 3];
pub type Triangle = [P3; 3];

#[derive(Clone, Copy, Debug)]
pub struct Bounds {
    pub min: P3,
    pub max: P3,
}

impl Bounds {
    pub fn width(&self) -> f64 {
        self.max[0] - self.min[0]
    }
    pub fn depth(&self) -> f64 {
        self.max[1] - self.min[1]
    }
    pub fn height(&self) -> f64 {
        self.max[2] - self.min[2]
    }
}

#[derive(Clone, Debug, Default)]
pub struct Mesh {
    pub triangles: Vec<Triangle>,
}

impl Mesh {
    pub fn bounds(&self) -> Result<Bounds> {
        if self.triangles.is_empty() {
            return Err(EngineError::mesh("mesh contains no triangles"));
        }
        let mut min = [f64::INFINITY; 3];
        let mut max = [f64::NEG_INFINITY; 3];
        for t in &self.triangles {
            for p in t {
                for k in 0..3 {
                    min[k] = min[k].min(p[k]);
                    max[k] = max[k].max(p[k]);
                }
            }
        }
        Ok(Bounds { min, max })
    }

    pub fn translated(&self, o: P3) -> Mesh {
        Mesh {
            triangles: self
                .triangles
                .iter()
                .map(|t| t.map(|p| [p[0] + o[0], p[1] + o[1], p[2] + o[2]]))
                .collect(),
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Transform {
    pub rotate_x_deg: f64,
    pub rotate_y_deg: f64,
    pub rotate_z_deg: f64,
    pub scale: f64,
    pub translate: P3,
}

impl Default for Transform {
    fn default() -> Self {
        Self { rotate_x_deg: 0.0, rotate_y_deg: 0.0, rotate_z_deg: 0.0, scale: 1.0, translate: [0.0; 3] }
    }
}

impl Transform {
    pub fn is_identity(&self) -> bool {
        self.rotate_x_deg == 0.0 && self.rotate_y_deg == 0.0 && self.rotate_z_deg == 0.0 && self.scale == 1.0 && self.translate == [0.0; 3]
    }

    /// About the mesh's bounding-box center, as Python's apply_transform does.
    pub fn apply(&self, mesh: &Mesh) -> Mesh {
        if self.is_identity() || mesh.triangles.is_empty() {
            return mesh.clone();
        }
        let b = mesh.bounds().expect("not empty");
        let o = [(b.min[0] + b.max[0]) / 2.0, (b.min[1] + b.max[1]) / 2.0, (b.min[2] + b.max[2]) / 2.0];
        let (sx, cx) = self.rotate_x_deg.to_radians().sin_cos();
        let (sy, cy) = self.rotate_y_deg.to_radians().sin_cos();
        let (sz, cz) = self.rotate_z_deg.to_radians().sin_cos();
        let s = self.scale;
        let t = [self.translate[0] + o[0], self.translate[1] + o[1], self.translate[2] + o[2]];
        let f = |p: P3| -> P3 {
            let (x, y, z) = ((p[0] - o[0]) * s, (p[1] - o[1]) * s, (p[2] - o[2]) * s);
            // X
            let (y, z) = (y * cx - z * sx, y * sx + z * cx);
            // Y
            let (x, z) = (x * cy + z * sy, -x * sy + z * cy);
            // Z
            let (x, y) = (x * cz - y * sz, x * sz + y * cz);
            [x + t[0], y + t[1], z + t[2]]
        };
        Mesh { triangles: mesh.triangles.iter().map(|tri| tri.map(f)).collect() }
    }
}

fn area2(a: P3, b: P3, c: P3) -> f64 {
    let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    let ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let cr = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
    cr[0] * cr[0] + cr[1] * cr[1] + cr[2] * cr[2]
}

pub fn load_mesh(path: &Path) -> Result<Mesh> {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    let data = std::fs::read(path).map_err(|e| EngineError::mesh(format!("can't read {}: {e}", path.display())))?;
    match ext.as_str() {
        "stl" => load_stl(&data),
        "obj" => load_obj(&String::from_utf8_lossy(&data)),
        "stp" | "step" => Err(EngineError::mesh("STEP files are turned into meshes by the caller (Hangar sends STL)")),
        other => Err(EngineError::mesh(format!("unsupported mesh format .{other}; expected .stl or .obj"))),
    }
}

pub fn load_stl(data: &[u8]) -> Result<Mesh> {
    if data.len() < 84 {
        return Err(EngineError::mesh("STL file is too small"));
    }
    let count = u32::from_le_bytes(data[80..84].try_into().unwrap()) as usize;
    if 84 + count * 50 == data.len() {
        let mut triangles = Vec::with_capacity(count);
        for i in 0..count {
            let o = 84 + i * 50;
            let f = |k: usize| f32::from_le_bytes(data[o + 4 * k..o + 4 * k + 4].try_into().unwrap()) as f64;
            let p1 = [f(3), f(4), f(5)];
            let p2 = [f(6), f(7), f(8)];
            let p3 = [f(9), f(10), f(11)];
            if area2(p1, p2, p3) > 1e-12 {
                triangles.push([p1, p2, p3]);
            }
        }
        if triangles.is_empty() {
            return Err(EngineError::mesh("binary STL contains no non-degenerate triangles"));
        }
        return Ok(Mesh { triangles });
    }
    let text = String::from_utf8_lossy(data);
    let mut verts: Vec<P3> = Vec::with_capacity(3);
    let mut triangles = Vec::new();
    for line in text.lines() {
        let mut it = line.split_whitespace();
        if it.next().map(|w| w.eq_ignore_ascii_case("vertex")) != Some(true) {
            continue;
        }
        let nums: Vec<f64> = it.map(|w| w.parse::<f64>()).collect::<std::result::Result<_, _>>().map_err(|_| EngineError::mesh(format!("invalid ASCII STL vertex line: {line:?}")))?;
        if nums.len() != 3 {
            continue;
        }
        verts.push([nums[0], nums[1], nums[2]]);
        if verts.len() == 3 {
            if area2(verts[0], verts[1], verts[2]) > 1e-12 {
                triangles.push([verts[0], verts[1], verts[2]]);
            }
            verts.clear();
        }
    }
    if triangles.is_empty() {
        return Err(EngineError::mesh("ASCII STL contains no triangles"));
    }
    Ok(Mesh { triangles })
}

pub fn load_obj(text: &str) -> Result<Mesh> {
    let mut verts: Vec<P3> = Vec::new();
    let mut triangles = Vec::new();
    for raw in text.lines() {
        let line = raw.split('#').next().unwrap_or("").trim();
        let mut it = line.split_whitespace();
        match it.next().map(|w| w.to_ascii_lowercase()).as_deref() {
            Some("v") => {
                let n: Vec<f64> = it.take(3).map(|w| w.parse::<f64>()).collect::<std::result::Result<_, _>>().map_err(|_| EngineError::mesh(format!("invalid OBJ vertex line: {raw:?}")))?;
                if n.len() < 3 {
                    return Err(EngineError::mesh(format!("invalid OBJ vertex line: {raw:?}")));
                }
                verts.push([n[0], n[1], n[2]]);
            }
            Some("f") => {
                let mut face = Vec::new();
                for tok in it {
                    let idx: i64 = tok.split('/').next().unwrap_or("").parse().map_err(|_| EngineError::mesh(format!("invalid OBJ face line: {raw:?}")))?;
                    if idx == 0 {
                        return Err(EngineError::mesh(format!("OBJ vertex indices are 1-based: {raw:?}")));
                    }
                    let r = if idx > 0 { idx - 1 } else { verts.len() as i64 + idx };
                    let v = *verts.get(r as usize).filter(|_| r >= 0).ok_or_else(|| EngineError::mesh(format!("OBJ face references missing vertex {idx}: {raw:?}")))?;
                    face.push(v);
                }
                if face.len() < 3 {
                    return Err(EngineError::mesh(format!("invalid OBJ face line: {raw:?}")));
                }
                for i in 1..face.len() - 1 {
                    if area2(face[0], face[i], face[i + 1]) > 1e-12 {
                        triangles.push([face[0], face[i], face[i + 1]]);
                    }
                }
            }
            _ => {}
        }
    }
    if triangles.is_empty() {
        return Err(EngineError::mesh("OBJ contains no non-degenerate faces"));
    }
    Ok(Mesh { triangles })
}

/// A cube standing on the origin (tests).
pub fn cube_mesh(s: f64) -> Mesh {
    let v = [[0., 0., 0.], [s, 0., 0.], [s, s, 0.], [0., s, 0.], [0., 0., s], [s, 0., s], [s, s, s], [0., s, s]];
    let f = [(0, 2, 1), (0, 3, 2), (4, 5, 6), (4, 6, 7), (0, 1, 5), (0, 5, 4), (1, 2, 6), (1, 6, 5), (2, 3, 7), (2, 7, 6), (3, 0, 4), (3, 4, 7)];
    Mesh { triangles: f.iter().map(|&(a, b, c)| [v[a], v[b], v[c]]).collect() }
}
