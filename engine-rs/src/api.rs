//! Requests and answers, as the Python engine reads and writes them (electron_bridge.py:
//! _config_from_request, _support_from_request, _preview, _slice).

use crate::config::{BedInterface, PrintConfig, SupportConfig, TipType};
use crate::error::{EngineError, Result};
use crate::mesh::{load_mesh, Mesh, Transform};
use crate::pipeline::{self, Format, Parts};
use crate::supports::{brace_json, plan_from_preview, support_json};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;

fn f(v: &Value, k: &str, d: f64) -> Result<f64> {
    match v.get(k) {
        None | Some(Value::Null) => Ok(d),
        Some(x) => x.as_f64().or_else(|| x.as_str().and_then(|s| s.trim().parse().ok())).ok_or_else(|| EngineError::invalid(format!("{k} must be a number"))),
    }
}
fn u(v: &Value, k: &str, d: u32) -> Result<u32> {
    let x = f(v, k, d as f64)?;
    if x < 0.0 || x.fract() != 0.0 {
        return Err(EngineError::invalid(format!("{k} must be a whole number")));
    }
    Ok(x as u32)
}
fn b(v: &Value, k: &str, d: bool) -> bool {
    match v.get(k) {
        Some(Value::Bool(x)) => *x,
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0) != 0.0,
        Some(Value::String(s)) => !s.is_empty() && s != "false" && s != "0",
        _ => d,
    }
}
fn s<'a>(v: &'a Value, k: &str, d: &'a str) -> &'a str {
    v.get(k).and_then(|x| x.as_str()).unwrap_or(d)
}

/// The built-in machine profiles (config.PROFILES).
pub fn profile(name: &str) -> PrintConfig {
    let base = PrintConfig::default();
    match name {
        "elegoo-saturn-3-ultra" => PrintConfig { resolution_x: 11520, resolution_y: 5120, size_x_mm: 218.88, size_y_mm: 122.88, size_z_mm: 260.0, machine_name: "ELEGOO Saturn 3 Ultra".into(), max_pixels_per_layer: 70_000_000, ..base },
        "elegoo-jupiter-2-16k" => PrintConfig { resolution_x: 15120, resolution_y: 6230, size_x_mm: 302.40, size_y_mm: 161.98, size_z_mm: 300.0, machine_name: "ELEGOO Jupiter 2 16K".into(), ..base },
        "small-test" => PrintConfig { resolution_x: 160, resolution_y: 90, size_x_mm: 80.0, size_y_mm: 45.0, size_z_mm: 80.0, max_pixels_per_layer: 20_000, ..base },
        _ => base,
    }
}

/// {"type": "profiles", "profiles": {name: settings}}, the settings by their Python names
/// (dataclasses.asdict(PrintConfig)), as the Python engine answers.
pub fn profiles_json() -> Value {
    let mut map = serde_json::Map::new();
    for n in ["generic-2k", "elegoo-saturn-3-ultra", "elegoo-jupiter-2-16k", "small-test"] {
        let c = profile(n);
        map.insert(
            n.to_string(),
            json!({
                "resolution_x": c.resolution_x, "resolution_y": c.resolution_y,
                "size_x_mm": c.size_x_mm, "size_y_mm": c.size_y_mm, "size_z_mm": c.size_z_mm,
                "layer_height_mm": c.layer_height_mm, "exposure_time_s": c.exposure_time_s, "bottom_exposure_time_s": c.bottom_exposure_time_s,
                "bottom_layers": c.bottom_layers, "transition_layers": c.transition_layers,
                "lift_distance_mm": c.lift_distance_mm, "lift_speed_mm_min": c.lift_speed_mm_min,
                "retract_distance_mm": c.retract_distance_mm, "retract_speed_mm_min": c.retract_speed_mm_min,
                "wait_after_retract_s": c.wait_after_retract_s, "rest_before_lift_s": c.rest_before_lift_s, "rest_after_lift_s": c.rest_after_lift_s,
                "lift_distance2_mm": c.lift_distance2_mm, "lift_speed2_mm_min": c.lift_speed2_mm_min,
                "retract_distance2_mm": c.retract_distance2_mm, "retract_speed2_mm_min": c.retract_speed2_mm_min,
                "bottom_lift_distance_mm": c.bottom_lift_distance_mm, "bottom_lift_speed_mm_min": c.bottom_lift_speed_mm_min,
                "bottom_retract_distance_mm": c.bottom_retract_distance_mm, "bottom_retract_speed_mm_min": c.bottom_retract_speed_mm_min,
                "light_pwm": c.light_pwm, "bottom_light_pwm": c.bottom_light_pwm,
                "machine_name": c.machine_name, "resin_name": c.resin_name, "resin_density_g_ml": c.resin_density_g_ml,
                "center_model": c.center_model, "max_pixels_per_layer": c.max_pixels_per_layer,
            }),
        );
    }
    json!({"type": "profiles", "profiles": map})
}

pub fn print_config(req: &Value) -> Result<PrintConfig> {
    let c = profile(s(req, "profile", "generic-2k"));
    let p = req.get("printer").cloned().unwrap_or(json!({}));
    let cfg = PrintConfig {
        resolution_x: u(&p, "resolutionX", c.resolution_x)?,
        resolution_y: u(&p, "resolutionY", c.resolution_y)?,
        size_x_mm: f(&p, "sizeX", c.size_x_mm)?,
        size_y_mm: f(&p, "sizeY", c.size_y_mm)?,
        size_z_mm: f(&p, "sizeZ", c.size_z_mm)?,
        layer_height_mm: f(&p, "layerHeight", c.layer_height_mm)?,
        exposure_time_s: f(&p, "exposure", c.exposure_time_s)?,
        bottom_exposure_time_s: f(&p, "bottomExposure", c.bottom_exposure_time_s)?,
        bottom_layers: u(&p, "bottomLayers", c.bottom_layers)?,
        transition_layers: u(&p, "transitionLayers", c.transition_layers)?,
        lift_distance_mm: f(&p, "liftDistance", c.lift_distance_mm)?,
        lift_speed_mm_min: f(&p, "liftSpeed", c.lift_speed_mm_min)?,
        retract_distance_mm: f(&p, "retractDistance", c.retract_distance_mm)?,
        retract_speed_mm_min: f(&p, "retractSpeed", c.retract_speed_mm_min)?,
        wait_after_retract_s: f(&p, "waitAfterRetract", c.wait_after_retract_s)?,
        rest_before_lift_s: f(&p, "restBeforeLift", c.rest_before_lift_s)?,
        rest_after_lift_s: f(&p, "restAfterLift", c.rest_after_lift_s)?,
        lift_distance2_mm: f(&p, "liftDistance2", c.lift_distance2_mm)?,
        lift_speed2_mm_min: f(&p, "liftSpeed2", c.lift_speed2_mm_min)?,
        retract_distance2_mm: f(&p, "retractDistance2", c.retract_distance2_mm)?,
        retract_speed2_mm_min: f(&p, "retractSpeed2", c.retract_speed2_mm_min)?,
        bottom_lift_distance_mm: f(&p, "bottomLiftDistance", c.bottom_lift_distance_mm)?,
        bottom_lift_speed_mm_min: f(&p, "bottomLiftSpeed", c.bottom_lift_speed_mm_min)?,
        bottom_retract_distance_mm: f(&p, "bottomRetractDistance", c.bottom_retract_distance_mm)?,
        bottom_retract_speed_mm_min: f(&p, "bottomRetractSpeed", c.bottom_retract_speed_mm_min)?,
        light_pwm: u(&p, "lightPwm", c.light_pwm)?,
        bottom_light_pwm: u(&p, "bottomLightPwm", c.bottom_light_pwm)?,
        machine_name: s(&p, "machineName", &c.machine_name).to_string(),
        resin_name: s(&p, "resinName", &c.resin_name).to_string(),
        resin_density_g_ml: f(&p, "resinDensity", c.resin_density_g_ml)?,
        center_model: b(req, "centerModel", c.center_model),
        max_pixels_per_layer: f(&p, "maxPixelsPerLayer", c.max_pixels_per_layer as f64)? as u64,
    };
    cfg.validate()?;
    Ok(cfg)
}

fn radius(sv: &Value, diameter: &str, radius: &str, d: f64) -> Result<f64> {
    if sv.get(diameter).is_some() {
        Ok(f(sv, diameter, d * 2.0)? * 0.5)
    } else {
        f(sv, radius, d)
    }
}

pub fn support_config(req: &Value) -> Result<SupportConfig> {
    let sv = req.get("support").cloned().unwrap_or(json!({}));
    let d = SupportConfig::default();
    let contact_d = f(&sv, "sphericalContactDiameter", 0.6)?;
    let inset = if sv.get("sphericalContactInsetPercent").is_some() {
        contact_d * f(&sv, "sphericalContactInsetPercent", 50.0)?.clamp(5.0, 95.0) / 100.0
    } else {
        f(&sv, "sphericalContactInset", contact_d * 0.5)?
    };
    let mut sc = SupportConfig {
        enabled: b(&sv, "enabled", true),
        model_lift_mm: f(&sv, "modelLift", 5.0)?,
        mesh_minima_enabled: b(&sv, "meshMinimaEnabled", true),
        min_island_area_mm2: f(&sv, "minIslandArea", 0.08)?,
        overhang_angle_deg: f(&sv, "overhangAngle", 45.0)?,
        support_spacing_mm: f(&sv, "spacing", 3.0)?,
        peel_density_enabled: b(&sv, "peelDensityEnabled", true),
        peel_area_ref_mm2: f(&sv, "peelAreaRef", 50.0)?,
        peel_max_boost: f(&sv, "peelMaxBoost", 2.0)?,
        cup_detection_enabled: b(&sv, "cupDetectionEnabled", true),
        cup_min_area_mm2: f(&sv, "cupMinArea", 5.0)?,
        primary_supports_enabled: b(&sv, "primarySupportsEnabled", false),
        primary_density_multiplier: f(&sv, "primaryDensityMultiplier", 2.0)?,
        primary_area_radius_mm: radius(&sv, "primaryAreaDiameter", "primaryAreaRadius", 4.0)?,
        primary_max_extra_per_island: u(&sv, "primaryMaxExtra", 8)?,
        post_radius_mm: radius(&sv, "postDiameter", "postRadius", 0.28)?,
        tip_radius_mm: radius(&sv, "tipDiameter", "tipRadius", 0.18)?,
        tip_type: TipType::parse(s(&sv, "tipType", "cone"))?,
        spherical_contact_enabled: b(&sv, "sphericalContactEnabled", false),
        spherical_contact_diameter_mm: contact_d,
        spherical_contact_inset_mm: inset,
        tip_length_mm: f(&sv, "tipLength", 0.8)?,
        tip_sphere_diameter_mm: f(&sv, "tipSphereDiameter", d.tip_sphere_diameter_mm)?,
        tip_sphere_depth_mm: f(&sv, "tipSphereDepth", d.tip_sphere_depth_mm)?,
        foot_radius_mm: radius(&sv, "footDiameter", "footRadius", 0.8)?,
        // a skate unless the request says otherwise (every print with supports gets one)
        bed_interface: BedInterface::parse(s(&sv, "bedInterface", "skate"))?,
        raft_margin_mm: f(&sv, "raftOffset", f(&sv, "raftMargin", 0.6)?)?,
        raft_chamfer_width_mm: f(&sv, "raftChamferWidth", 0.4)?,
        raft_chamfer_angle_deg: f(&sv, "raftChamferAngle", d.raft_chamfer_angle_deg)?,
        bed_interface_thickness_mm: f(&sv, "bedInterfaceThickness", 0.35)?,
        skate_rim_height_mm: f(&sv, "skateRimHeight", d.skate_rim_height_mm)?,
        skate_rim_width_mm: f(&sv, "skateRimWidth", d.skate_rim_width_mm)?,
        skate_label_enabled: b(&sv, "skateLabel", d.skate_label_enabled),
        skate_label_depth_mm: f(&sv, "skateLabelDepth", d.skate_label_depth_mm)?,
        skate_labels: Vec::new(),
        skate_logo_enabled: b(&sv, "skateLogo", d.skate_logo_enabled),
        skate_logo_size_mm: f(&sv, "skateLogoSize", d.skate_logo_size_mm)?.clamp(2.0, 30.0),
        skate_logo_layers: f(&sv, "skateLogoLayers", d.skate_logo_layers as f64)?.round().clamp(1.0, 20.0) as u32,
        brace_enabled: b(&sv, "braceEnabled", true),
        brace_radius_mm: radius(&sv, "braceDiameter", "braceRadius", 0.18)?,
        brace_height_mm: f(&sv, "braceHeight", 3.0)?,
        brace_max_distance_mm: f(&sv, "braceDistance", 8.0)?,
        brace_interval_mm: f(&sv, "braceInterval", 0.0)?,
        collision_clearance_mm: f(&sv, "collisionClearance", 0.08)?,
        tree_supports_enabled: b(&sv, "treeSupportsEnabled", true),
        perfect: b(&sv, "perfect", false),
        max_support_angle_deg: f(&sv, "maxSupportAngle", 35.0)?,
        max_base_reach_mm: f(&sv, "maxBaseReach", 20.0)?,
        tree_stress_factor: f(&sv, "treeStressFactor", 8.0)?,
        enforcers_enabled: b(&sv, "enforcersEnabled", true),
        enforcer_reach_mm: f(&sv, "enforcerReach", 10.0)?,
        enforcer_min_drop_mm: f(&sv, "enforcerMinDrop", 1.0)?,
        max_supports_per_island: u(&sv, "maxSupportsPerIsland", 48)?,
        analysis_max_pixels: f(&sv, "analysisPixels", 250_000.0)? as u64,
        base_taper: f(&sv, "baseTaper", d.base_taper)?,
        joint_sphere_scale: f(&sv, "jointSphereScale", d.joint_sphere_scale)?,
    };
    // Densities (supports per cm²), in place of spacing: the fewest anywhere (minDensity, on small
    // patches) and the most (maxDensity, on big flat areas, where peel density pushes toward it). The
    // planner works in spacing, so they become its spacing and its densest boost: a grid `s` mm apart
    // holds 100 / s² per cm², and density goes as the boost squared.
    let min_d = sv.get("minDensity").and_then(|v| v.as_f64());
    let max_d = sv.get("maxDensity").and_then(|v| v.as_f64());
    if let Some(min) = min_d {
        if !(min > 0.0 && min.is_finite()) {
            return Err(EngineError::config("minDensity must be a positive number of supports per cm²"));
        }
        sc.support_spacing_mm = 10.0 / min.sqrt();
        if let Some(max) = max_d {
            if !(max >= min && max.is_finite()) {
                return Err(EngineError::config("maxDensity must be at least minDensity"));
            }
            sc.peel_max_boost = (max / min).sqrt();
        }
    } else if max_d.is_some() {
        return Err(EngineError::config("maxDensity needs minDensity"));
    }
    sc.validate()?;
    Ok(sc)
}

fn transform(v: &Value) -> Result<Transform> {
    Ok(Transform {
        rotate_x_deg: f(v, "rotateX", 0.0)?,
        rotate_y_deg: f(v, "rotateY", 0.0)?,
        rotate_z_deg: f(v, "rotateZ", 0.0)?,
        scale: f(v, "scale", 1.0)?,
        translate: [f(v, "translateX", 0.0)?, f(v, "translateY", 0.0)?, f(v, "translateZ", 0.0)?],
    })
}

pub fn parts(req: &Value) -> Result<Parts> {
    let whole = transform(req.get("transform").unwrap_or(&json!({})))?;
    if let Some(models) = req.get("models").and_then(|m| m.as_array()).filter(|m| !m.is_empty()) {
        let mut mesh = Mesh::default();
        let mut labels = Vec::new();
        let mut pieces = Vec::new();
        for m in models {
            let path = m.get("inputPath").or_else(|| m.get("path")).and_then(|p| p.as_str()).ok_or_else(|| EngineError::invalid("model entry is missing inputPath"))?;
            let one = load_mesh(&PathBuf::from(path))?;
            let t = transform(m.get("transform").unwrap_or(&json!({})))?;
            let placed = t.apply(&one);
            // its name, and where its middle is (for the skate's label)
            let name = m.get("name").and_then(|v| v.as_str()).map(str::to_string)
                .unwrap_or_else(|| PathBuf::from(path).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default());
            match placed.bounds() {
                Ok(b) => labels.push((name, (b.min[0] + b.max[0]) * 0.5 + whole.translate[0], (b.min[1] + b.max[1]) * 0.5 + whole.translate[1])),
                Err(_) => labels.push((name, f64::NAN, f64::NAN)),
            }
            let start = mesh.triangles.len();
            mesh.triangles.extend(placed.triangles);
            pieces.push(crate::pipeline::Piece { start, end: mesh.triangles.len(), support: m.get("support").filter(|v| v.is_object()).cloned() });
        }
        // the parts are where they print: only a whole-plate move applies
        let t = Transform { translate: whole.translate, ..Transform::default() };
        return Ok(Parts { mesh, preserve: true, transform: t, labels, pieces });
    }
    let path = req.get("inputPath").and_then(|p| p.as_str()).ok_or_else(|| EngineError::invalid("give models or inputPath"))?;
    let name = PathBuf::from(path).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    // one part, centred by the engine: its label goes on the biggest skate
    let mesh = load_mesh(&PathBuf::from(path))?;
    let pieces = vec![crate::pipeline::Piece { start: 0, end: mesh.triangles.len(), support: None }];
    Ok(Parts { mesh, preserve: false, transform: whole, labels: vec![(name, f64::NAN, f64::NAN)], pieces })
}

fn manual_points(req: &Value) -> Vec<[f64; 3]> {
    req.get("manualSupports")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|e| {
                    if e.is_object() {
                        Some([e.get("x")?.as_f64()?, e.get("y")?.as_f64()?, e.get("z")?.as_f64()?])
                    } else {
                        let a = e.as_array()?;
                        Some([a.first()?.as_f64()?, a.get(1)?.as_f64()?, a.get(2)?.as_f64()?])
                    }
                })
                .collect()
        })
        .unwrap_or_default()
}

/// POST /api/v1/preview: plan the supports for the 3D view.
/// Per-part supports: when any model carries its own `support`, each part's choice (a part without
/// one takes the plate's). A part's `{ enabled: false }` is None; one with `candidates` is Auto.
fn choices(req: &Value, parts: &Parts) -> Result<Option<Vec<crate::pipeline::Choice>>> {
    use crate::pipeline::Choice;
    if !parts.pieces.iter().any(|p| p.support.is_some()) {
        return Ok(None);
    }
    let plate = req.get("support").cloned().unwrap_or(json!({}));
    let one = |v: &Value| -> Result<Choice> {
        if v.get("enabled").and_then(|e| e.as_bool()) == Some(false) {
            return Ok(Choice::None);
        }
        if let Some(c) = v.get("candidates").and_then(|c| c.as_array()).filter(|c| !c.is_empty()) {
            return Ok(Choice::Auto(c.iter().map(|x| support_config(&json!({ "support": x }))).collect::<Result<Vec<_>>>()?));
        }
        Ok(Choice::Profile(support_config(&json!({ "support": v }))?))
    };
    parts.pieces.iter().map(|p| one(p.support.as_ref().unwrap_or(&plate))).collect::<Result<Vec<_>>>().map(Some)
}

/// The support settings with the parts' names for the skate's label.
fn support_for(req: &Value, parts: &Parts) -> Result<SupportConfig> {
    let mut support = support_config(req)?;
    if support.skate_label_enabled {
        support.skate_labels = parts.labels.clone();
    }
    Ok(support)
}

pub fn preview(req: &Value, progress: &(dyn Fn(String) + Sync), cancel: &AtomicBool) -> Result<Value> {
    let cfg = print_config(req)?;
    let parts = parts(req)?;
    // supports per part (models[].support): each planned with its own choice, one base under all
    if let Some(ch) = choices(req, &parts)? {
        let mut plate = support_for(req, &parts)?;
        plate.enabled = true;
        let given = req.get("previewPlan").filter(|v| v.is_object()).map(|v| plan_from_preview(v, &cfg, &plate)).filter(|g| g.has_geometry());
        let (mut p, infos) = pipeline::prepare_parts(&parts, &cfg, &plate, &ch, given, progress, cancel)?;
        hollow_into(&mut p, &cfg, &plate, req, progress, cancel)?;
        let mut answer = preview_answer(&cfg, &plate, p)?;
        answer["parts"] = json!(infos);
        return Ok(answer);
    }
    // Auto: support.candidates, lightest first; each is planned in turn and the first whose tips
    // carry the biggest layer's peel (peel_stress under TIP_STRESS_LIMIT_MPA) is kept, else the last
    let candidates: Vec<Value> = req.get("support").and_then(|s| s.get("candidates")).and_then(|c| c.as_array()).cloned().unwrap_or_default();
    if !candidates.is_empty() && req.get("previewPlan").filter(|v| v.is_object()).is_none() {
        let mut tried = Vec::new();
        let mut kept = None;
        for (i, c) in candidates.iter().enumerate() {
            let mut one = req.clone();
            one["support"] = c.clone();
            progress(format!("auto: trying support profile {} of {}", i + 1, candidates.len()));
            let support = support_for(&one, &parts)?;
            let p = pipeline::prepare(&parts, &cfg, &support, None, &manual_points(&one), progress, cancel)?;
            let stress = p.report.as_ref().map(|r| r.peel_stress_mpa).unwrap_or(0.0);
            let ok = stress <= crate::supports::planner::TIP_STRESS_LIMIT_MPA;
            tried.push(json!({ "index": i, "peelStressMpa": if stress.is_finite() { json!((stress * 1000.0).round() / 1000.0) } else { Value::Null }, "tips": p.plan.tip_count(), "holds": ok }));
            kept = Some((i, p, support));
            if ok {
                break;
            }
        }
        let (i, mut p, support) = kept.expect("a candidate");
        hollow_into(&mut p, &cfg, &support, req, progress, cancel)?;
        let mut answer = preview_answer(&cfg, &support, p)?;
        answer["auto"] = json!({ "picked": i, "tried": tried, "limitMpa": crate::supports::planner::TIP_STRESS_LIMIT_MPA, "pressureMpa": crate::supports::planner::PEEL_PRESSURE_MPA });
        return Ok(answer);
    }
    let support = support_for(req, &parts)?;
    // given supports (previewPlan, as for slice): nothing is planned, only the base and the name made
    // again for them (Hangar, after parts were moved or turned with their supports)
    let given = req.get("previewPlan").filter(|v| v.is_object()).map(|v| plan_from_preview(v, &cfg, &support));
    let given = given.filter(|g| g.has_geometry());
    let mut p = pipeline::prepare(&parts, &cfg, &support, given, &manual_points(req), progress, cancel)?;
    if !support.enabled && b(req, "checkIslands", false) {
        // no supports: say which bits would start in mid-air
        p.report = Some(crate::supports::planner::floating_islands(&p.prepared, &cfg, &support, progress, cancel)?);
    }
    hollow_into(&mut p, &cfg, &support, req, progress, cancel)?;
    preview_answer(&cfg, &support, p)
}

/// Hollow the parts if the request asks (its `hollow`), and drop the supports whose tips would land in a
/// drain hole (there's nothing there to hold), making the base again for the rest.
fn hollow_into(p: &mut pipeline::Prepared, cfg: &PrintConfig, support: &SupportConfig, req: &Value, progress: &(dyn Fn(String) + Sync), cancel: &AtomicBool) -> Result<()> {
    p.hollow = crate::hollow::plan(&p.prepared, cfg, &crate::hollow::HollowConfig::from_json(req.get("hollow"))?, progress, cancel)?;
    if let Some(h) = &p.hollow {
        let before = p.plan.supports.len();
        p.plan.supports.retain(|s| !h.in_hole(s.tip[0], s.tip[1], s.tip[2], s.tip_radius));
        if p.plan.supports.len() != before {
            progress(format!("{} supports dropped: their tips were in drain holes", before - p.plan.supports.len()));
            p.plan.base = crate::supports::base::BasePlan::for_supports(&p.plan.supports, cfg, support);
        }
    }
    Ok(())
}

fn preview_answer(cfg: &PrintConfig, support: &SupportConfig, p: pipeline::Prepared) -> Result<Value> {
    let cfg = cfg.clone();
    let support = support.clone();
    let bounds = p.prepared.mesh.bounds()?;
    let raft = if support.enabled { p.plan.base.as_ref().map(|b| b.json(support.raft_margin_mm)) } else { None };
    Ok(json!({
        "type": "preview",
        "bed": {"x": cfg.size_x_mm, "y": cfg.size_y_mm, "z": cfg.size_z_mm},
        "bounds": {"minX": bounds.min[0], "minY": bounds.min[1], "minZ": bounds.min[2], "maxX": bounds.max[0], "maxY": bounds.max[1], "maxZ": bounds.max[2]},
        "layers": p.prepared.layer_count,
        "supports": p.plan.supports.iter().map(|s| support_json(s, &cfg, &support)).collect::<Vec<_>>(),
        "braces": p.plan.braces.iter().map(|b| brace_json(b, &cfg)).collect::<Vec<_>>(),
        "raft": raft,
        "supportCount": p.plan.tip_count(),
        "materialLiftMm": p.model_lift,
        "report": p.report.map(|r| r.json()).unwrap_or_else(|| crate::supports::planner::Report::default().json()),
        "hollow": p.hollow.as_ref().map(|h| h.json()),
    }))
}

/// POST /api/v1/slice: write the printer file (and the layer images).
pub fn slice(req: &Value, progress: &(dyn Fn(String) + Sync), cancel: &AtomicBool) -> Result<Value> {
    let cfg = print_config(req)?;
    let parts = parts(req)?;
    let support = support_for(req, &parts)?;
    let output = PathBuf::from(req.get("outputPath").and_then(|v| v.as_str()).ok_or_else(|| EngineError::invalid("outputPath is required"))?);
    let format = Format::parse(s(req, "format", "goo"))?;
    let preview_dir = match req.get("previewDir").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
        Some(d) => PathBuf::from(d),
        None => std::env::temp_dir().join(format!("rspreview_{}", std::process::id())),
    };
    let scale = f(req, "previewScale", 1.0)?.max(1.0) as u32;
    // the supports Hangar shows, sliced exactly (what you see is what you print)
    let given = req.get("previewPlan").filter(|v| v.is_object()).map(|v| plan_from_preview(v, &cfg, &support));
    let given = given.filter(|g| g.has_geometry() || support.bed_interface.is_base());
    let mut p = if let Some(ch) = choices(req, &parts)? {
        let mut plate = support.clone();
        plate.enabled = true;
        let given = req.get("previewPlan").filter(|v| v.is_object()).map(|v| plan_from_preview(v, &cfg, &plate)).filter(|g| g.has_geometry());
        pipeline::prepare_parts(&parts, &cfg, &plate, &ch, given, progress, cancel)?.0
    } else {
        pipeline::prepare(&parts, &cfg, &support, given, &manual_points(req), progress, cancel)?
    };
    hollow_into(&mut p, &cfg, &support, req, progress, cancel)?;
    let out = pipeline::slice(&p, &cfg, format, &output, Some(&preview_dir), scale, progress, cancel)?;
    Ok(json!({
        "type": "done",
        "outputPath": output.to_string_lossy(),
        "layers": out.layers,
        "supports": out.supports,
        "materialMl": out.material_ml,
        "printSeconds": out.print_seconds,
        "previewDir": preview_dir.to_string_lossy(),
        "previewLayerCount": out.layers,
        "report": p.report.map(|r| r.json()),
    }))
}
