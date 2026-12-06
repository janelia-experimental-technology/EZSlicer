//! Supports: the plan (what to build), stamping it into layers, and the base under it.
//!
//! A support is three points in millimetres: where its tip touches the part (`tip`), the bend
//! between tip and post (`joint`), and where the post stands (`base`: on the plate, on the part,
//! or on another support's trunk for a tree branch). The tip is a cone from the joint to the part;
//! the post narrows from `base_radius` at the bottom to `joint_radius` at the joint, and a ball
//! sits at the joint (and optionally at the tip) so the pieces meet without a notch. Slanted
//! pieces are cut as ellipses, as a slanted rod really crosses a layer.
//!
//! The raft or skate is built from where the posts stand on the plate (base.rs), not from the
//! part's whole shadow.

pub mod base;
pub mod label;
pub mod logo;
pub mod planner;

use crate::config::{BedInterface, PrintConfig, SupportConfig, TipType};
use crate::layer::Layer;
use serde_json::{json, Value};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// stands on the plate
    Bed,
    /// stands on the part below it
    Model,
    /// a branch leaning onto another support's trunk
    Tree,
}

impl Kind {
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Bed => "bed",
            Kind::Model => "model",
            Kind::Tree => "tree",
        }
    }
    pub fn parse(s: &str) -> Self {
        match s {
            "model" | "enforcer" => Kind::Model,
            "tree" => Kind::Tree,
            _ => Kind::Bed,
        }
    }
}

#[derive(Clone, Debug)]
pub struct Support {
    pub tip: [f64; 3],
    pub joint: [f64; 3],
    pub base: [f64; 3],
    pub tip_radius: f64,
    pub joint_radius: f64,
    pub base_radius: f64,
    pub kind: Kind,
    /// why it's there: island, overhang, minima, manual, rescue
    pub role: &'static str,
    /// tips this post carries (itself plus branches leaning on it)
    pub load: u32,
    pub tip_type: TipType,
    /// the part's surface normal at the tip (unit, pointing out of the part)
    pub normal: [f64; 3],
    /// supports per cm² peel density aimed for where this tip went (0: not known)
    pub density: f64,
}

#[derive(Clone, Debug)]
pub struct Brace {
    pub a: [f64; 3],
    pub b: [f64; 3],
    pub radius: f64,
}

#[derive(Clone, Debug)]
pub struct Plan {
    pub supports: Vec<Support>,
    pub braces: Vec<Brace>,
    /// the raft or skate outline(s) in mm, if any
    pub base: Option<base::BasePlan>,
    pub bed_interface: BedInterface,
    pub joint_sphere_scale: f64,
    pub spherical_contact: Option<(f64, f64)>, // (radius, inset) mm
    /// the tip's ball: its diameter over the tip's (a thinner tip on fine detail gets a smaller ball
    /// to match), and how far its centre sits into the part, mm
    pub tip_ball_ratio: f64,
    pub tip_ball_depth: f64,
    pub foot_radius: f64,
    pub interface_thickness: f64,
    pub model_lift: f64,
}

impl Plan {
    pub fn empty(support: &SupportConfig) -> Self {
        Plan {
            supports: Vec::new(),
            braces: Vec::new(),
            base: None,
            bed_interface: support.bed_interface,
            joint_sphere_scale: support.joint_sphere_scale,
            spherical_contact: support.spherical_contact_enabled.then(|| (support.spherical_contact_diameter_mm / 2.0, support.spherical_contact_inset_mm)),
            tip_ball_ratio: if support.tip_sphere_diameter_mm > 0.0 && support.tip_radius_mm > 0.0 { support.tip_sphere_diameter_mm / (2.0 * support.tip_radius_mm) } else { 1.0 },
            tip_ball_depth: support.tip_sphere_depth_mm,
            foot_radius: support.foot_radius_mm,
            interface_thickness: support.bed_interface_thickness_mm,
            model_lift: support.model_lift_mm,
        }
    }

    /// supports with a tip on the part (not the trunks branches meet on)
    pub fn tip_count(&self) -> usize {
        self.supports.iter().filter(|s| s.role != planner::COLUMN_ROLE).count()
    }

    pub fn has_geometry(&self) -> bool {
        !self.supports.is_empty() || !self.braces.is_empty()
    }
}

// ---- stamping -------------------------------------------------------------------------------

fn lerp3(a: [f64; 3], b: [f64; 3], t: f64) -> [f64; 3] {
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
}

/// The cut through a round rod from a (radius ra) to b (radius rb) at height z, if it crosses.
/// A rod leaning at angle θ crosses a layer as an ellipse r/cosθ long along the lean, r across.
fn stamp_rod(layer: &mut Layer, cfg: &PrintConfig, a: [f64; 3], b: [f64; 3], ra: f64, rb: f64, z: f64) {
    let (lo, hi) = if a[2] <= b[2] { (a, b) } else { (b, a) };
    let (rlo, rhi) = if a[2] <= b[2] { (ra, rb) } else { (rb, ra) };
    let dz = hi[2] - lo[2];
    let (dx, dy) = (hi[0] - lo[0], hi[1] - lo[1]);
    let h = (dx * dx + dy * dy).sqrt();
    if dz < 1e-9 {
        // lying flat (a brace across a layer): only on the layers it lies in
        let r = rlo.max(rhi);
        if (z - lo[2]).abs() > r {
            return;
        }
        let w = (r * r - (z - lo[2]).powi(2)).max(0.0).sqrt();
        let steps = (h / (w.max(cfg.min_pixel_mm()) * 0.5)).ceil().max(1.0) as usize;
        for s in 0..=steps {
            let p = lerp3(lo, hi, s as f64 / steps as f64);
            disk_mm(layer, cfg, p[0], p[1], w);
        }
        return;
    }
    if z < lo[2] || z > hi[2] {
        return;
    }
    let t = (z - lo[2]) / dz;
    let c = lerp3(lo, hi, t);
    let r = rlo + (rhi - rlo) * t;
    let len = (h * h + dz * dz).sqrt();
    let stretch = len / dz; // 1 / cos(lean)
    if h < 1e-9 || stretch < 1.001 {
        disk_mm(layer, cfg, c[0], c[1], r);
    } else {
        ellipse_mm(layer, cfg, c[0], c[1], r * stretch.min(4.0), r, dx / h, dy / h);
    }
}

/// Filled disk at (x, y) mm, radius r mm.
pub fn disk_mm(layer: &mut Layer, cfg: &PrintConfig, x: f64, y: f64, r: f64) {
    ellipse_mm(layer, cfg, x, y, r, r, 1.0, 0.0);
}

/// Filled ellipse: semi-axis `a` along the unit direction (ux, uy), `b` across it. mm.
pub fn ellipse_mm(layer: &mut Layer, cfg: &PrintConfig, x: f64, y: f64, a: f64, b: f64, ux: f64, uy: f64) {
    let (px, py) = (cfg.pixel_size_x_mm(), cfg.pixel_size_y_mm());
    // at least the one pixel under the center, so thin rods never vanish
    let a = a.max(px.min(py) * 0.5);
    let b = b.max(px.min(py) * 0.5);
    let reach = a.max(b);
    let y0 = ((y - reach) / py - 0.5).floor().max(0.0) as i64;
    let y1 = (((y + reach) / py - 0.5).ceil() as i64).min(layer.height as i64 - 1);
    // in a frame along (u, v): (d·u)^2/a^2 + (d·v)^2/b^2 <= 1, with d = (dx, dyy)
    let (vx, vy) = (-uy, ux);
    let (ia2, ib2) = (1.0 / (a * a), 1.0 / (b * b));
    let qa = ux * ux * ia2 + vx * vx * ib2; // dx^2 coefficient
    for row in y0..=y1 {
        let dyy = (row as f64 + 0.5) * py - y;
        let qb = 2.0 * dyy * (ux * uy * ia2 + vx * vy * ib2);
        let qc = dyy * dyy * (uy * uy * ia2 + vy * vy * ib2) - 1.0;
        let disc = qb * qb - 4.0 * qa * qc;
        if disc < 0.0 {
            continue;
        }
        let s = disc.sqrt();
        let (dx0, dx1) = ((-qb - s) / (2.0 * qa), (-qb + s) / (2.0 * qa));
        let x0 = ((x + dx0) / px - 0.5).ceil() as i64;
        let x1 = ((x + dx1) / px - 0.5).floor() as i64;
        if x1 >= x0 {
            layer.set_span(row, x0, x1);
        } else {
            // narrower than a pixel here: the nearest one
            let xc = ((x + (dx0 + dx1) * 0.5) / px - 0.5).round() as i64;
            layer.set_span(row, xc, xc);
        }
    }
}

fn ball(layer: &mut Layer, cfg: &PrintConfig, c: [f64; 3], r: f64, z: f64) {
    let dz = z - c[2];
    if r <= 0.0 || dz.abs() > r {
        return;
    }
    disk_mm(layer, cfg, c[0], c[1], (r * r - dz * dz).sqrt());
}

/// Add the supports, braces and base that cross layer `index` (its middle height).
pub fn stamp(layer: &mut Layer, cfg: &PrintConfig, plan: &Plan, index: usize) {
    let z = (index as f64 + 0.5) * cfg.layer_height_mm;
    if let Some(base) = &plan.base {
        base.stamp(layer, cfg, z);
    }
    for b in &plan.braces {
        stamp_rod(layer, cfg, b.a, b.b, b.radius, b.radius, z);
    }
    for s in &plan.supports {
        let (ball_c, ball_r) = tip_ball(s, plan);
        let top = (s.tip[2].max(s.joint[2]) + s.joint_radius.max(s.tip_radius * 1.6) * plan.joint_sphere_scale.max(1.0)).max(ball_c[2] + ball_r);
        if z < s.base[2] - s.base_radius || z > top {
            continue;
        }
        if s.kind == Kind::Bed && plan.bed_interface == BedInterface::Feet && z <= plan.interface_thickness {
            disk_mm(layer, cfg, s.base[0], s.base[1], plan.foot_radius.max(s.base_radius));
        }
        stamp_rod(layer, cfg, s.base, s.joint, s.base_radius, s.joint_radius, z);
        let tip_r = match s.tip_type {
            TipType::Cylinder => s.joint_radius,
            _ => s.tip_radius,
        };
        stamp_rod(layer, cfg, s.joint, s.tip, s.joint_radius, tip_r, z);
        // the ball at the bend, so the tip and the post meet without a notch
        ball(layer, cfg, s.joint, s.joint_radius * plan.joint_sphere_scale, z);
        if s.kind != Kind::Bed {
            // where a branch or a post stands on something: a small ball too
            ball(layer, cfg, s.base, s.base_radius * plan.joint_sphere_scale.max(1.0), z);
        }
        // the ball where the tip meets the part (tip_ball: its size and how deep it sits)
        ball(layer, cfg, ball_c, ball_r, z);
        if let Some((r, inset)) = plan.spherical_contact {
            // a ball half sunk into the part at the tip
            let off = r - inset.min(2.0 * r);
            let c = [s.tip[0] + s.normal[0] * off, s.tip[1] + s.normal[1] * off, s.tip[2] + s.normal[2] * off];
            ball(layer, cfg, c, r, z);
        }
    }
}

/// The ball where a tip meets the part: its centre and radius. As wide as the tip there times the
/// plan's ratio (a sphere tip's own ball is 1.6 times the tip), its centre `tip_ball_depth` into the
/// part along the surface's normal (the normal points out of the part).
pub fn tip_ball(s: &Support, plan: &Plan) -> ([f64; 3], f64) {
    if s.role == planner::COLUMN_ROLE {
        return (s.tip, 0.0); // a trunk has no tip of its own
    }
    let r = match s.tip_type {
        TipType::Sphere => s.tip_radius * 1.6,
        TipType::Cylinder => s.joint_radius,
        _ => s.tip_radius,
    } * plan.tip_ball_ratio;
    let d = plan.tip_ball_depth;
    ([s.tip[0] - s.normal[0] * d, s.tip[1] - s.normal[1] * d, s.tip[2] - s.normal[2] * d], r)
}

// ---- JSON (the API's preview answer and the previewPlan Hangar sends back) --------------------

// the plan settings support_json needs (it is handed the support settings, not the plan)
fn plan_for_json(support: &SupportConfig) -> Plan {
    Plan::empty(support)
}

pub fn support_json(s: &Support, cfg: &PrintConfig, support: &SupportConfig) -> Value {
    let (ball_c, ball_r) = tip_ball(s, &plan_for_json(support));
    let layer = |z: f64| ((z / cfg.layer_height_mm) - 0.5).round().max(0.0) as i64;
    json!({
        "x": s.tip[0], "y": s.tip[1], "z": s.tip[2],
        "baseX": s.base[0], "baseY": s.base[1], "baseZ": s.base[2],
        "jointX": s.joint[0], "jointY": s.joint[1], "jointZ": s.joint[2],
        "topLayer": layer(s.tip[2]), "baseLayer": layer(s.base[2]), "jointLayer": layer(s.joint[2]),
        "kind": s.kind.as_str(), "role": s.role, "load": s.load, "junctions": [],
        // the old viewer's single-radius post; new fields carry the real shape
        "trunkScale": 1.0,
        "postRadius": s.joint_radius,
        "tipRadius": s.tip_radius,
        "baseRadius": s.base_radius,
        "jointRadius": s.joint_radius,
        "jointSphereRadius": s.joint_radius * support.joint_sphere_scale,
        // the ball where the tip meets the part (a sphere tip's own ball is 1.6 times the tip)
        // the ball where the tip meets the part: its radius and centre (tip_ball)
        "tipSphereRadius": ball_r,
        "tipSphereX": ball_c[0], "tipSphereY": ball_c[1], "tipSphereZ": ball_c[2],
        "tipType": s.tip_type.as_str(),
        // peel density's aim where this tip went, supports per cm² (big flat areas: more)
        "density": (s.density * 100.0).round() / 100.0,
        "normal": {"x": s.normal[0], "y": s.normal[1], "z": s.normal[2]},
        "sphericalContactEnabled": support.spherical_contact_enabled,
        "sphericalContactDiameter": support.spherical_contact_diameter_mm,
        "sphericalContactInset": support.spherical_contact_inset_mm,
        "sphericalContactInsetPercent": if support.spherical_contact_diameter_mm > 0.0 { 100.0 * support.spherical_contact_inset_mm / support.spherical_contact_diameter_mm } else { 50.0 },
        "footRadius": support.foot_radius_mm,
        "bedInterfaceThickness": support.bed_interface_thickness_mm,
    })
}

pub fn brace_json(b: &Brace, cfg: &PrintConfig) -> Value {
    let layer = |z: f64| ((z / cfg.layer_height_mm) - 0.5).round().max(0.0) as i64;
    json!({
        "x0": b.a[0], "y0": b.a[1], "z0": b.a[2], "x1": b.b[0], "y1": b.b[1], "z1": b.b[2], "z": b.a[2],
        "startLayer": layer(b.a[2].min(b.b[2])), "endLayer": layer(b.a[2].max(b.b[2])), "radius": b.radius,
    })
}

fn kind_of(e: &Value) -> Kind {
    Kind::parse(e.get("kind").and_then(|v| v.as_str()).unwrap_or("bed"))
}

fn num(v: &Value, k: &str) -> Option<f64> {
    v.get(k).and_then(|x| x.as_f64())
}

/// Hangar sends the supports it shows back with the slice, so the print is exactly what it saw.
pub fn plan_from_preview(payload: &Value, cfg: &PrintConfig, support: &SupportConfig) -> Plan {
    let mut plan = Plan::empty(support);
    for e in payload.get("supports").and_then(|v| v.as_array()).into_iter().flatten() {
        let (Some(x), Some(y)) = (num(e, "x"), num(e, "y")) else { continue };
        let z = num(e, "z").unwrap_or_else(|| (num(e, "topLayer").unwrap_or(0.0) + 1.0) * cfg.layer_height_mm);
        let joint = [num(e, "jointX").unwrap_or(x), num(e, "jointY").unwrap_or(y), num(e, "jointZ").unwrap_or(z)];
        let base = [num(e, "baseX").unwrap_or(joint[0]), num(e, "baseY").unwrap_or(joint[1]), num(e, "baseZ").unwrap_or(0.0)];
        let post = num(e, "jointRadius").or_else(|| num(e, "postRadius")).unwrap_or(support.post_radius_mm);
        let n = e.get("normal").cloned().unwrap_or(Value::Null);
        plan.supports.push(Support {
            tip: [x, y, z],
            joint,
            base,
            tip_radius: num(e, "tipRadius").unwrap_or(support.tip_radius_mm),
            joint_radius: post * num(e, "trunkScale").unwrap_or(1.0),
            base_radius: num(e, "baseRadius").unwrap_or(post * num(e, "trunkScale").unwrap_or(1.0)),
            kind: Kind::parse(e.get("kind").and_then(|v| v.as_str()).unwrap_or("bed")),
            // a trunk's tip is its joint (planner::column)
            role: if e.get("role").and_then(|v| v.as_str()) == Some(planner::COLUMN_ROLE) || (joint == [x, y, z] && kind_of(e) == Kind::Bed) { planner::COLUMN_ROLE } else { "previewed" },
            load: e.get("load").and_then(|v| v.as_u64()).unwrap_or(1) as u32,
            tip_type: e.get("tipType").and_then(|v| v.as_str()).and_then(|s| TipType::parse(s).ok()).unwrap_or(support.tip_type),
            normal: [num(&n, "x").unwrap_or(0.0), num(&n, "y").unwrap_or(0.0), num(&n, "z").unwrap_or(-1.0)],
            density: num(e, "density").unwrap_or(0.0),
        });
    }
    for e in payload.get("braces").and_then(|v| v.as_array()).into_iter().flatten() {
        let (Some(x0), Some(y0), Some(x1), Some(y1)) = (num(e, "x0"), num(e, "y0"), num(e, "x1"), num(e, "y1")) else { continue };
        let z0 = num(e, "z0").or_else(|| num(e, "z")).unwrap_or(0.0);
        let z1 = num(e, "z1").unwrap_or(z0);
        plan.braces.push(Brace { a: [x0, y0, z0], b: [x1, y1, z1], radius: num(e, "radius").unwrap_or(support.brace_radius_mm) });
    }
    plan.base = base::BasePlan::for_supports(&plan.supports, cfg, support);
    plan
}

#[cfg(test)]
mod tests {
    use super::*;

    fn one_post(tip_type: TipType) -> (PrintConfig, Plan) {
        let cfg = PrintConfig::default();
        let support = SupportConfig { bed_interface: BedInterface::Feet, ..Default::default() };
        let mut plan = Plan::empty(&support);
        plan.supports.push(Support {
            tip: [20.0, 20.0, 6.0], joint: [20.0, 20.0, 5.2], base: [20.0, 20.0, 0.0],
            tip_radius: 0.2, joint_radius: 0.3, base_radius: 0.45, kind: Kind::Bed, role: "test", load: 1, tip_type, normal: [0.0, 0.0, -1.0], density: 0.0,
        });
        (cfg, plan)
    }

    fn on_at(cfg: &PrintConfig, plan: &Plan, z: f64) -> u64 {
        let index = (z / cfg.layer_height_mm - 0.5).round() as usize;
        let mut l = Layer::new(cfg.resolution_x, cfg.resolution_y);
        stamp(&mut l, cfg, plan, index);
        l.normalize();
        l.count_on()
    }

    #[test]
    fn a_ball_where_the_tip_meets_the_part() {
        let (cfg, plan) = one_post(TipType::Cone);
        // just above the tip's point only the ball is left, as wide as the tip
        let above = on_at(&cfg, &plan, 6.1);
        assert!(above > 0, "the tip's ball reaches above the contact point");
        assert_eq!(on_at(&cfg, &plan, 6.3), 0, "and no further than the tip's radius");
    }

    #[test]
    fn the_ball_at_the_bend_is_as_wide_as_the_post() {
        assert_eq!(SupportConfig::default().joint_sphere_scale, 1.0);
    }
    #[test]
    fn the_tip_ball_has_its_own_size_and_sits_as_deep_as_asked() {
        let cfg = PrintConfig::default();
        let at = |diameter: f64, depth: f64| {
            let support = SupportConfig { bed_interface: BedInterface::Feet, tip_radius_mm: 0.2, tip_sphere_diameter_mm: diameter, tip_sphere_depth_mm: depth, ..Default::default() };
            let (_, mut plan) = one_post(TipType::Cone);
            let e = Plan::empty(&support);
            plan.tip_ball_ratio = e.tip_ball_ratio;
            plan.tip_ball_depth = e.tip_ball_depth;
            (tip_ball(&plan.supports[0], &plan), plan)
        };
        // as wide as the tip, centre on the surface (the tip at z 6, the normal pointing down)
        let ((c, r), _) = at(0.0, 0.0);
        assert!((r - 0.2).abs() < 1e-9 && (c[2] - 6.0).abs() < 1e-9);
        // its own diameter
        let ((_, r), _) = at(0.6, 0.0);
        assert!((r - 0.3).abs() < 1e-9);
        // positive: into the part (up, as the part is above a tip); negative: out of it
        let ((c, _), plan) = at(0.6, 0.15);
        assert!((c[2] - 6.15).abs() < 1e-9, "{c:?}");
        let ((c2, _), _) = at(0.6, -0.1);
        assert!((c2[2] - 5.9).abs() < 1e-9);
        // and it is stamped there: above the tip by depth + radius
        assert!(on_at(&cfg, &plan, 6.4) > 0, "the ball reaches 6.45");
        assert_eq!(on_at(&cfg, &plan, 6.5), 0);
        // a thinner tip (fine detail) gets a ball smaller in step
        let (_, plan) = at(0.6, 0.0);
        let mut thin = plan.supports[0].clone();
        thin.tip_radius = 0.1;
        assert!((tip_ball(&thin, &plan).1 - 0.15).abs() < 1e-9);
    }

}
