//! Parts in, printer file out (Python: pipeline.slice_to_file), on every core.
//!
//! Each layer is cut, has its supports stamped in, is coded for the printer file and (if asked)
//! written as a PNG, all in parallel; this thread only puts the file together.

use crate::config::{PrintConfig, SupportConfig};
use crate::error::{EngineError, Result};
use crate::formats::{ctb, goo};
use crate::mesh::{Mesh, Transform};
use crate::preview::pictures;
use crate::slicing::{prepare_mesh, render_layer, PreparedMesh};
use crate::supports::{self, planner, Plan};
use rayon::prelude::*;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Format {
    Ctb,
    Goo,
}

impl Format {
    pub fn parse(s: &str) -> Result<Self> {
        match s.trim_start_matches('.').to_ascii_lowercase().as_str() {
            "ctb" => Ok(Format::Ctb),
            "goo" => Ok(Format::Goo),
            _ => Err(EngineError::config("output format must be 'goo' or 'ctb'")),
        }
    }
}

/// The parts, already placed (`preserve`: they're where they print, as Hangar sends them).
pub struct Parts {
    pub mesh: Mesh,
    pub preserve: bool,
    /// whole-plate move (translate only, when preserve)
    pub transform: Transform,
    /// each part's name and where its middle is (x, y mm; NaN: not known)
    pub labels: Vec<(String, f64, f64)>,
    /// each part's triangles (a range of mesh.triangles) and its own `support` from the request, if it
    /// has one (per-part supports: prepare_parts)
    pub pieces: Vec<Piece>,
}

pub struct Piece {
    pub start: usize,
    pub end: usize,
    pub support: Option<serde_json::Value>,
}

/// A part's own support choice (per-part supports).
pub enum Choice {
    /// it stands on the plate, no supports
    None,
    Profile(SupportConfig),
    /// the lightest of these whose tips hold its own biggest layer's peel
    Auto(Vec<SupportConfig>),
}

/// Place the parts each at its own height: `lifts[k]` for piece k (0: on the plate).
fn place_pieces(parts: &Parts, cfg: &PrintConfig, lifts: &[f64]) -> Result<PreparedMesh> {
    let t = &parts.transform;
    let mut mesh = parts.mesh.clone();
    for (p, &lift) in parts.pieces.iter().zip(lifts) {
        for tri in &mut mesh.triangles[p.start..p.end] {
            for v in tri.iter_mut() {
                v[2] += lift;
            }
        }
    }
    prepare_mesh(&mesh, cfg, t.translate[2], (t.translate[0], t.translate[1]), true)
}

/// Supports per part: each part planned on its own with its own choice (Auto judged on its own
/// biggest layer and tips), the supports put together, one base made under all of them and kept out
/// from under the parts that stand on the plate. `plate` is the plate's settings (the base, the
/// lift, the names). → the plan and, for each part, { index, choice, picked, tips, peelStressMpa, holds }.
pub fn prepare_parts(
    parts: &Parts,
    cfg: &PrintConfig,
    plate: &SupportConfig,
    choices: &[Choice],
    given: Option<Plan>,
    progress: &(dyn Fn(String) + Sync),
    cancel: &AtomicBool,
) -> Result<(Prepared, Vec<serde_json::Value>)> {
    use serde_json::json;
    cfg.validate()?;
    let lift = plate.model_lift_mm;
    let lifts: Vec<f64> = choices.iter().map(|c| if matches!(c, Choice::None) { 0.0 } else { lift }).collect();
    let prepared = place_pieces(parts, cfg, &lifts)?;
    // where the parts with no supports stand: the base keeps 1 mm away
    let mut keep_out = Vec::new();
    for (p, c) in parts.pieces.iter().zip(choices) {
        if matches!(c, Choice::None) {
            let tris = &prepared.mesh.triangles[p.start..p.end];
            let (mut a, mut b) = ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]);
            for v in tris.iter().flatten() {
                a = [a[0].min(v[0]), a[1].min(v[1])];
                b = [b[0].max(v[0]), b[1].max(v[1])];
            }
            keep_out.push([a[0] - 1.0, a[1] - 1.0, b[0] + 1.0, b[1] + 1.0]);
        }
    }
    // the names on the base: only of parts standing on it
    let mut plate = plate.clone();
    plate.skate_labels = plate.skate_labels.iter().zip(choices).filter(|(_, c)| !matches!(c, Choice::None)).map(|(l, _)| l.clone()).collect();
    let mut infos = Vec::new();
    let (mut plan, report) = match given {
        Some(p) => {
            progress(format!("reusing {} previously generated supports", p.supports.len()));
            (p, None)
        }
        None => {
            let mut plan = Plan::empty(&plate);
            let mut report = planner::Report::default();
            let mut areas: Vec<f64> = Vec::new();
            for (k, (p, c)) in parts.pieces.iter().zip(choices).enumerate() {
                if matches!(c, Choice::None) {
                    infos.push(json!({ "index": k, "choice": "none" }));
                    continue;
                }
                let piece = Mesh { triangles: prepared.mesh.triangles[p.start..p.end].to_vec() };
                let own = prepare_mesh(&piece, cfg, 0.0, (0.0, 0.0), true)?;
                progress(format!("planning supports for part {} of {}", k + 1, parts.pieces.len()));
                let (one, r, picked, tried) = match c {
                    Choice::Profile(sc) => {
                        let (pl, r) = planner::plan(&own, cfg, sc, &[], progress, cancel)?;
                        (pl, r, None, Vec::new())
                    }
                    Choice::Auto(cands) => {
                        let mut tried = Vec::new();
                        let mut kept = None;
                        for (i, sc) in cands.iter().enumerate() {
                            let (pl, r) = planner::plan(&own, cfg, sc, &[], progress, cancel)?;
                            let ok = r.peel_stress_mpa <= planner::TIP_STRESS_LIMIT_MPA;
                            tried.push(json!({ "index": i, "peelStressMpa": if r.peel_stress_mpa.is_finite() { json!((r.peel_stress_mpa * 1000.0).round() / 1000.0) } else { serde_json::Value::Null }, "tips": pl.tip_count(), "holds": ok }));
                            kept = Some((i, pl, r));
                            if ok {
                                break;
                            }
                        }
                        let (i, pl, r) = kept.ok_or_else(|| EngineError::invalid("auto needs candidates"))?;
                        (pl, r, Some(i), tried)
                    }
                    Choice::None => unreachable!(),
                };
                let stress = r.peel_stress_mpa;
                infos.push(json!({
                    "index": k, "choice": if picked.is_some() { "auto" } else { "profile" }, "picked": picked, "tried": tried,
                    "tips": one.tip_count(),
                    "peelStressMpa": if stress.is_finite() { json!((stress * 1000.0).round() / 1000.0) } else { serde_json::Value::Null },
                    "holds": stress <= planner::TIP_STRESS_LIMIT_MPA,
                }));
                plan.supports.extend(one.supports);
                plan.braces.extend(one.braces);
                report.failed_routes += r.failed_routes;
                report.residual_islands.extend(r.residual_islands);
                report.trees += r.trees;
                report.slenderness = report.slenderness.max(r.slenderness);
                report.unreached_overhangs += r.unreached_overhangs;
                report.tip_contact_mm2 += r.tip_contact_mm2;
                report.peak_layer_mm2 = report.peak_layer_mm2.max(r.peak_layer_mm2);
                report.peel_stress_mpa = report.peel_stress_mpa.max(stress);
                if areas.len() < r.layer_areas_mm2.len() {
                    areas.resize(r.layer_areas_mm2.len(), 0.0);
                }
                for (a, b) in areas.iter_mut().zip(&r.layer_areas_mm2) {
                    *a += b;
                }
            }
            report.tips = plan.tip_count();
            report.layer_areas_mm2 = areas;
            (plan, Some(report))
        }
    };
    plan.base = crate::supports::base::BasePlan::for_supports_avoiding(&plan.supports, cfg, &plate, &keep_out);
    progress(format!("planned {} supports across {} parts", plan.supports.len(), parts.pieces.len()));
    Ok((Prepared { prepared, plan, report, model_lift: lift, hollow: None }, infos))
}

pub struct Prepared {
    pub prepared: PreparedMesh,
    pub plan: Plan,
    pub report: Option<planner::Report>,
    pub model_lift: f64,
    /// what hollowing empties from each layer (shell, infill, drain holes), if asked for
    pub hollow: Option<crate::hollow::HollowPlan>,
}

fn place(parts: &Parts, cfg: &PrintConfig, lift: f64) -> Result<PreparedMesh> {
    let t = &parts.transform;
    let mesh = if parts.preserve { parts.mesh.clone() } else { Transform { translate: [0.0; 3], ..*t }.apply(&parts.mesh) };
    prepare_mesh(&mesh, cfg, lift + t.translate[2], (t.translate[0], t.translate[1]), parts.preserve)
}

/// Place the parts, raised on their supports, and plan the supports (or take the given plan).
/// With nothing to stand on (no supports needed), the parts go back down onto the plate.
pub fn prepare(
    parts: &Parts,
    cfg: &PrintConfig,
    support: &SupportConfig,
    given: Option<Plan>,
    manual: &[[f64; 3]],
    progress: &(dyn Fn(String) + Sync),
    cancel: &AtomicBool,
) -> Result<Prepared> {
    cfg.validate()?;
    support.validate()?;
    let lift = if support.enabled { support.model_lift_mm } else { 0.0 };
    let prepared = place(parts, cfg, lift)?;
    progress(format!("prepared mesh: {} layers", prepared.layer_count));
    if !support.enabled {
        return Ok(Prepared { plan: Plan::empty(support), prepared, report: None, model_lift: 0.0, hollow: None });
    }
    let (plan, report) = match given {
        Some(p) => {
            progress(format!("reusing {} previously generated supports", p.supports.len()));
            (p, None)
        }
        None => {
            progress("planning supports".into());
            let (p, r) = planner::plan(&prepared, cfg, support, manual, progress, cancel)?;
            (p, Some(r))
        }
    };
    if !plan.has_geometry() && lift > 0.0 {
        progress("no support structure generated; dropping model to build plate".into());
        let prepared = place(parts, cfg, 0.0)?;
        return Ok(Prepared { prepared, plan: Plan::empty(support), report, model_lift: 0.0, hollow: None });
    }
    Ok(Prepared { prepared, plan, report, model_lift: lift, hollow: None })
}

pub struct SliceOutput {
    pub layers: usize,
    pub supports: usize,
    pub material_ml: f64,
    pub print_seconds: u32,
}

enum Coded {
    Ctb(ctb::CtbLayer),
    Goo(goo::GooLayer),
}

/// Cut every layer, stamp the supports, write the printer file (and the layer PNGs).
pub fn slice(
    p: &Prepared,
    cfg: &PrintConfig,
    format: Format,
    output: &PathBuf,
    preview_dir: Option<&PathBuf>,
    preview_scale: u32,
    progress: &(dyn Fn(String) + Sync),
    cancel: &AtomicBool,
) -> Result<SliceOutput> {
    let n = p.prepared.layer_count;
    progress(format!("writing {}", if format == Format::Ctb { "ctb" } else { "goo" }));
    progress(format!("rendering layers with {} threads", rayon::current_num_threads()));
    if let Some(dir) = preview_dir {
        std::fs::create_dir_all(dir)?;
    }
    let done = AtomicUsize::new(0);
    let interval = (n / 20).max(1);
    let coded: Vec<Result<(Coded, u64)>> = (0..n)
        .into_par_iter()
        .map(|i| {
            if cancel.load(Ordering::Relaxed) {
                return Err(EngineError::canceled());
            }
            let mut layer = render_layer(&p.prepared, cfg, i);
            if let Some(h) = &p.hollow {
                h.cut(&mut layer, cfg, i);
            }
            supports::stamp(&mut layer, cfg, &p.plan, i);
            layer.normalize();
            let on = layer.count_on();
            if let Some(dir) = preview_dir {
                std::fs::write(dir.join(format!("layer_{:05}.png", i + 1)), layer.to_png(preview_scale))?;
            }
            let c = match format {
                Format::Ctb => Coded::Ctb(ctb::encode_layer(i, &layer, cfg)),
                Format::Goo => Coded::Goo(goo::encode_layer(i, &layer, cfg)),
            };
            let k = done.fetch_add(1, Ordering::Relaxed) + 1;
            if k == 1 || k % interval == 0 {
                progress(format!("writing layer {k}/{n}"));
            }
            Ok((c, on))
        })
        .collect();
    let mut pixels_on = 0u64;
    let mut ctb_layers = Vec::new();
    let mut goo_layers = Vec::new();
    for r in coded {
        let (c, on) = r?;
        pixels_on += on;
        match c {
            Coded::Ctb(l) => ctb_layers.push(l),
            Coded::Goo(l) => goo_layers.push(l),
        }
    }
    let material_mm3 = pixels_on as f64 * cfg.pixel_area_mm2() * cfg.layer_height_mm;
    // the printer's preview pictures: the parts as placed (as the Python engine)
    let tris = &p.prepared.mesh.triangles;
    let bytes = match format {
        Format::Ctb => ctb::write(cfg, &ctb_layers, material_mm3, &pictures(tris, &ctb::PREVIEW_SIZES)),
        Format::Goo => goo::write(cfg, &goo_layers, material_mm3, &pictures(tris, &goo::PREVIEW_SIZES), &now_text()),
    };
    if let Some(parent) = output.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(output, bytes)?;
    Ok(SliceOutput { layers: n, supports: p.plan.supports.len(), material_ml: material_mm3 / 1000.0, print_seconds: cfg.estimate_print_seconds(n) })
}

/// "YYYY-MM-DD HH:MM:SS" (UTC) for the GOO header.
fn now_text() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) as i64;
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // civil from days (Howard Hinnant)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02} {:02}:{:02}:{:02}", rem / 3600, rem % 3600 / 60, rem % 60)
}
