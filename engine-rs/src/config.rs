//! Printer and resin settings (Python: resin_slicer/config.py, PrintConfig), and the support
//! settings (SupportConfig). Field names and defaults match the Python engine.

use crate::error::{EngineError, Result};

#[derive(Clone, Debug)]
pub struct PrintConfig {
    pub resolution_x: u32,
    pub resolution_y: u32,
    pub size_x_mm: f64,
    pub size_y_mm: f64,
    pub size_z_mm: f64,
    pub layer_height_mm: f64,
    pub exposure_time_s: f64,
    pub bottom_exposure_time_s: f64,
    pub bottom_layers: u32,
    pub transition_layers: u32,
    pub lift_distance_mm: f64,
    pub lift_speed_mm_min: f64,
    pub retract_distance_mm: f64,
    pub retract_speed_mm_min: f64,
    pub wait_after_retract_s: f64,
    pub rest_before_lift_s: f64,
    pub rest_after_lift_s: f64,
    pub lift_distance2_mm: f64,
    pub lift_speed2_mm_min: f64,
    pub retract_distance2_mm: f64,
    pub retract_speed2_mm_min: f64,
    pub bottom_lift_distance_mm: f64,
    pub bottom_lift_speed_mm_min: f64,
    pub bottom_retract_distance_mm: f64,
    pub bottom_retract_speed_mm_min: f64,
    pub light_pwm: u32,
    pub bottom_light_pwm: u32,
    pub machine_name: String,
    pub resin_name: String,
    pub resin_density_g_ml: f64,
    pub center_model: bool,
    pub max_pixels_per_layer: u64,
}

impl Default for PrintConfig {
    fn default() -> Self {
        Self {
            resolution_x: 1920,
            resolution_y: 1080,
            size_x_mm: 120.0,
            size_y_mm: 67.5,
            size_z_mm: 160.0,
            layer_height_mm: 0.05,
            exposure_time_s: 2.5,
            bottom_exposure_time_s: 35.0,
            bottom_layers: 6,
            transition_layers: 6,
            lift_distance_mm: 5.0,
            lift_speed_mm_min: 65.0,
            retract_distance_mm: 5.0,
            retract_speed_mm_min: 150.0,
            wait_after_retract_s: 0.2,
            rest_before_lift_s: 0.0,
            rest_after_lift_s: 0.0,
            lift_distance2_mm: 0.0,
            lift_speed2_mm_min: 0.0,
            retract_distance2_mm: 0.0,
            retract_speed2_mm_min: 0.0,
            bottom_lift_distance_mm: 0.0,
            bottom_lift_speed_mm_min: 0.0,
            bottom_retract_distance_mm: 0.0,
            bottom_retract_speed_mm_min: 0.0,
            light_pwm: 255,
            bottom_light_pwm: 255,
            machine_name: "Generic MSLA".into(),
            resin_name: "Standard".into(),
            resin_density_g_ml: 1.1,
            center_model: true,
            max_pixels_per_layer: 100_000_000,
        }
    }
}

impl PrintConfig {
    pub fn pixel_size_x_mm(&self) -> f64 {
        self.size_x_mm / self.resolution_x as f64
    }
    pub fn pixel_size_y_mm(&self) -> f64 {
        self.size_y_mm / self.resolution_y as f64
    }
    pub fn pixel_area_mm2(&self) -> f64 {
        self.pixel_size_x_mm() * self.pixel_size_y_mm()
    }
    pub fn min_pixel_mm(&self) -> f64 {
        self.pixel_size_x_mm().min(self.pixel_size_y_mm())
    }
    pub fn layer_count_for_height(&self, height_mm: f64) -> usize {
        ((height_mm / self.layer_height_mm).ceil() as i64).max(1) as usize
    }
    pub fn lift_distance_for(&self, bottom: bool) -> f64 {
        if bottom && self.bottom_lift_distance_mm > 0.0 { self.bottom_lift_distance_mm } else { self.lift_distance_mm }
    }
    pub fn lift_speed_for(&self, bottom: bool) -> f64 {
        if bottom && self.bottom_lift_speed_mm_min > 0.0 { self.bottom_lift_speed_mm_min } else { self.lift_speed_mm_min }
    }
    pub fn retract_distance_for(&self, bottom: bool) -> f64 {
        if bottom && self.bottom_retract_distance_mm > 0.0 { self.bottom_retract_distance_mm } else { self.retract_distance_mm }
    }
    pub fn retract_speed_for(&self, bottom: bool) -> f64 {
        if bottom && self.bottom_retract_speed_mm_min > 0.0 { self.bottom_retract_speed_mm_min } else { self.retract_speed_mm_min }
    }

    /// The print time the file headers carry (Python: formats/*._estimate_print_time).
    pub fn estimate_print_seconds(&self, layer_count: usize) -> u32 {
        let lift = self.lift_distance_mm / self.lift_speed_mm_min.max(1.0) * 60.0;
        let retract = self.retract_distance_mm / self.retract_speed_mm_min.max(1.0) * 60.0;
        let regular = self.exposure_time_s + lift + retract + self.wait_after_retract_s;
        let bottom = self.bottom_exposure_time_s + lift + retract + self.wait_after_retract_s;
        let n_bottom = layer_count.min(self.bottom_layers as usize) as f64;
        let n_rest = layer_count.saturating_sub(self.bottom_layers as usize) as f64;
        (n_bottom * bottom + n_rest * regular) as u32
    }

    pub fn validate(&self) -> Result<()> {
        let positive = [
            ("resolution_x", self.resolution_x as f64),
            ("resolution_y", self.resolution_y as f64),
            ("size_x_mm", self.size_x_mm),
            ("size_y_mm", self.size_y_mm),
            ("size_z_mm", self.size_z_mm),
            ("layer_height_mm", self.layer_height_mm),
            ("exposure_time_s", self.exposure_time_s),
            ("bottom_exposure_time_s", self.bottom_exposure_time_s),
            ("lift_speed_mm_min", self.lift_speed_mm_min),
            ("retract_speed_mm_min", self.retract_speed_mm_min),
            ("resin_density_g_ml", self.resin_density_g_ml),
        ];
        for (name, v) in positive {
            if !(v > 0.0) {
                return Err(EngineError::config(format!("{name} must be positive")));
            }
        }
        let nonneg = [
            ("lift_distance_mm", self.lift_distance_mm),
            ("retract_distance_mm", self.retract_distance_mm),
            ("wait_after_retract_s", self.wait_after_retract_s),
            ("rest_before_lift_s", self.rest_before_lift_s),
            ("rest_after_lift_s", self.rest_after_lift_s),
            ("lift_distance2_mm", self.lift_distance2_mm),
            ("lift_speed2_mm_min", self.lift_speed2_mm_min),
            ("retract_distance2_mm", self.retract_distance2_mm),
            ("retract_speed2_mm_min", self.retract_speed2_mm_min),
            ("bottom_lift_distance_mm", self.bottom_lift_distance_mm),
            ("bottom_lift_speed_mm_min", self.bottom_lift_speed_mm_min),
            ("bottom_retract_distance_mm", self.bottom_retract_distance_mm),
            ("bottom_retract_speed_mm_min", self.bottom_retract_speed_mm_min),
        ];
        for (name, v) in nonneg {
            if v < 0.0 {
                return Err(EngineError::config(format!("{name} cannot be negative")));
            }
        }
        if self.light_pwm > 255 || self.bottom_light_pwm > 255 {
            return Err(EngineError::config("light PWM values must be in the 0..255 range"));
        }
        let pixels = self.resolution_x as u64 * self.resolution_y as u64;
        if pixels > self.max_pixels_per_layer {
            return Err(EngineError::config(format!(
                "layer resolution is {pixels} pixels, above the configured safety limit of {}",
                self.max_pixels_per_layer
            )));
        }
        Ok(())
    }
}

/// How the supports meet the build plate.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BedInterface {
    None,
    Feet,
    Raft,
    Skate,
}

impl BedInterface {
    pub fn parse(s: &str) -> Result<Self> {
        match s.to_ascii_lowercase().as_str() {
            "none" => Ok(Self::None),
            "feet" => Ok(Self::Feet),
            "raft" => Ok(Self::Raft),
            "skate" => Ok(Self::Skate),
            other => Err(EngineError::config(format!("bed_interface must be one of: none, feet, raft, skate (not {other:?})"))),
        }
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Feet => "feet",
            Self::Raft => "raft",
            Self::Skate => "skate",
        }
    }
    /// A raft or a skate: one solid base under the supports.
    pub fn is_base(self) -> bool {
        matches!(self, Self::Raft | Self::Skate)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TipType {
    Cone,
    Sphere,
    Cylinder,
}

impl TipType {
    pub fn parse(s: &str) -> Result<Self> {
        match s.to_ascii_lowercase().as_str() {
            "cone" => Ok(Self::Cone),
            "sphere" => Ok(Self::Sphere),
            "cylinder" => Ok(Self::Cylinder),
            other => Err(EngineError::config(format!("tip_type must be one of: cone, sphere, cylinder (not {other:?})"))),
        }
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Cone => "cone",
            Self::Sphere => "sphere",
            Self::Cylinder => "cylinder",
        }
    }
}

/// Support settings. The names follow the Python SupportConfig; the request keys are camelCase
/// (api.rs). A few are new in the Rust engine: base_taper (posts get thicker toward the plate)
/// and joint_sphere_scale (the ball at every bend and at the tip).
#[derive(Clone, Debug)]
pub struct SupportConfig {
    pub enabled: bool,
    pub model_lift_mm: f64,
    pub mesh_minima_enabled: bool,
    pub min_island_area_mm2: f64,
    pub overhang_angle_deg: f64,
    pub support_spacing_mm: f64,
    pub peel_density_enabled: bool,
    pub peel_area_ref_mm2: f64,
    pub peel_max_boost: f64,
    pub cup_detection_enabled: bool,
    pub cup_min_area_mm2: f64,
    pub primary_supports_enabled: bool,
    pub primary_density_multiplier: f64,
    pub primary_area_radius_mm: f64,
    pub primary_max_extra_per_island: u32,
    pub post_radius_mm: f64,
    pub tip_radius_mm: f64,
    pub tip_type: TipType,
    pub spherical_contact_enabled: bool,
    pub spherical_contact_diameter_mm: f64,
    pub spherical_contact_inset_mm: f64,
    pub tip_length_mm: f64,
    /// The ball where each tip meets the part: its diameter (0: as wide as the tip there) and how far
    /// its centre sits into the part along the surface's normal (0: on the surface; negative: out of it).
    pub tip_sphere_diameter_mm: f64,
    pub tip_sphere_depth_mm: f64,
    pub foot_radius_mm: f64,
    pub bed_interface: BedInterface,
    pub raft_margin_mm: f64,
    pub raft_chamfer_width_mm: f64,
    pub raft_chamfer_angle_deg: f64,
    pub bed_interface_thickness_mm: f64,
    /// Skate: how high its rim stands from the plate, mm (the pad inside stays bed_interface_thickness_mm).
    pub skate_rim_height_mm: f64,
    /// Skate: the rim's width at its top, mm. Its outside slopes in at raft_chamfer_angle_deg.
    pub skate_rim_width_mm: f64,
    /// Skate: the parts' names raised on the rim's top (label.rs).
    pub skate_label_enabled: bool,
    /// how high the letters stand above the rim, mm
    pub skate_label_depth_mm: f64,
    /// the names to print, each with where its part's middle is (x, y mm): filled from the request's models
    pub skate_labels: Vec<(String, f64, f64)>,
    /// Skate: the jET logo's paper plane, raised on the floor inside the rim in a staggered pattern
    pub skate_logo_enabled: bool,
    /// how wide each plane is, mm
    pub skate_logo_size_mm: f64,
    /// how many layers the planes stand above the floor
    pub skate_logo_layers: u32,
    pub brace_enabled: bool,
    pub brace_radius_mm: f64,
    pub brace_height_mm: f64,
    pub brace_max_distance_mm: f64,
    pub brace_interval_mm: f64,
    pub collision_clearance_mm: f64,
    pub tree_supports_enabled: bool,
    /// Perfect supports (planner.rs): knees instead of long leaning posts, posts merging into trunks
    /// again and again, slender posts thickened. Off: the classic planner (posts lean onto trunks).
    pub perfect: bool,
    pub max_support_angle_deg: f64,
    pub max_base_reach_mm: f64,
    pub tree_stress_factor: f64,
    pub enforcers_enabled: bool,
    pub enforcer_reach_mm: f64,
    pub enforcer_min_drop_mm: f64,
    pub max_supports_per_island: u32,
    pub analysis_max_pixels: u64,
    /// Post radius at the plate as a multiple of its radius under the tip (1 = straight posts).
    pub base_taper: f64,
    /// Ball at each bend / tip joint, as a multiple of the post radius there (0 = none).
    pub joint_sphere_scale: f64,
}

impl Default for SupportConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            model_lift_mm: 5.0,
            mesh_minima_enabled: true,
            min_island_area_mm2: 0.08,
            overhang_angle_deg: 45.0,
            support_spacing_mm: 3.0,
            peel_density_enabled: true,
            peel_area_ref_mm2: 50.0,
            peel_max_boost: 2.0,
            cup_detection_enabled: true,
            cup_min_area_mm2: 5.0,
            primary_supports_enabled: false,
            primary_density_multiplier: 2.0,
            primary_area_radius_mm: 4.0,
            primary_max_extra_per_island: 8,
            post_radius_mm: 0.28,
            tip_radius_mm: 0.18,
            tip_type: TipType::Cone,
            spherical_contact_enabled: false,
            spherical_contact_diameter_mm: 0.6,
            spherical_contact_inset_mm: 0.05,
            tip_length_mm: 0.8,
            tip_sphere_diameter_mm: 0.0,
            tip_sphere_depth_mm: 0.0,
            foot_radius_mm: 0.8,
            bed_interface: BedInterface::Skate,
            raft_margin_mm: 0.6,
            raft_chamfer_width_mm: 0.4,
            raft_chamfer_angle_deg: 60.0,
            bed_interface_thickness_mm: 0.35,
            skate_rim_height_mm: 1.5,
            skate_rim_width_mm: 1.0,
            skate_label_enabled: true,
            skate_label_depth_mm: 0.3,
            skate_labels: Vec::new(),
            skate_logo_enabled: true,
            skate_logo_size_mm: 5.0,
            skate_logo_layers: 3,
            brace_enabled: true,
            brace_radius_mm: 0.18,
            brace_height_mm: 3.0,
            brace_max_distance_mm: 8.0,
            brace_interval_mm: 0.0,
            collision_clearance_mm: 0.08,
            tree_supports_enabled: true,
            perfect: false,
            max_support_angle_deg: 35.0,
            max_base_reach_mm: 20.0,
            tree_stress_factor: 8.0,
            enforcers_enabled: true,
            enforcer_reach_mm: 10.0,
            enforcer_min_drop_mm: 1.0,
            max_supports_per_island: 48,
            analysis_max_pixels: 250_000,
            base_taper: 1.6,
            // the ball at each bend is as wide as the post there
            joint_sphere_scale: 1.0,
        }
    }
}

impl SupportConfig {
    pub fn validate(&self) -> Result<()> {
        let c = |ok: bool, msg: &str| if ok { Ok(()) } else { Err(EngineError::config(msg)) };
        c(self.model_lift_mm >= 0.0, "model_lift_mm cannot be negative")?;
        c(self.overhang_angle_deg > 0.0 && self.overhang_angle_deg < 90.0, "overhang_angle_deg must be between 0 and 90 degrees")?;
        c(self.primary_density_multiplier >= 1.0, "primary_density_multiplier must be at least 1")?;
        c(self.spherical_contact_diameter_mm > 0.0, "spherical_contact_diameter_mm must be positive")?;
        c((0.0..80.0).contains(&self.max_support_angle_deg), "max_support_angle_deg must be between 0 and 80 degrees")?;
        c(self.tree_stress_factor > 0.0, "tree_stress_factor must be positive")?;
        c(self.raft_chamfer_angle_deg > 0.0 && self.raft_chamfer_angle_deg < 90.0, "raft_chamfer_angle_deg must be between 0 and 90 degrees")?;
        c(self.bed_interface_thickness_mm > 0.0, "bed_interface_thickness_mm must be positive")?;
        c(self.skate_rim_height_mm <= 10.0, "skateRimHeight must be at most 10 mm")?;
        c(self.base_taper >= 1.0 && self.base_taper <= 4.0, "baseTaper must be between 1 and 4")?;
        c(self.joint_sphere_scale >= 0.0 && self.joint_sphere_scale <= 3.0, "jointSphereScale must be between 0 and 3")?;
        c(self.tip_sphere_diameter_mm >= 0.0 && self.tip_sphere_diameter_mm <= 5.0, "tipSphereDiameter must be between 0 and 5 mm")?;
        c(self.tip_sphere_depth_mm.abs() <= 5.0, "tipSphereDepth must be between -5 and 5 mm")?;
        for (name, v) in [
            ("support_spacing_mm", self.support_spacing_mm),
            ("post_radius_mm", self.post_radius_mm),
            ("tip_radius_mm", self.tip_radius_mm),
            ("tip_length_mm", self.tip_length_mm),
            ("foot_radius_mm", self.foot_radius_mm),
            ("brace_radius_mm", self.brace_radius_mm),
            ("brace_height_mm", self.brace_height_mm),
            ("brace_max_distance_mm", self.brace_max_distance_mm),
            ("max_base_reach_mm", self.max_base_reach_mm),
        ] {
            c(v > 0.0, &format!("{name} must be positive"))?;
        }
        for (name, v) in [
            ("brace_interval_mm", self.brace_interval_mm),
            ("raft_margin_mm", self.raft_margin_mm),
            ("raft_chamfer_width_mm", self.raft_chamfer_width_mm),
            ("collision_clearance_mm", self.collision_clearance_mm),
            ("min_island_area_mm2", self.min_island_area_mm2),
            ("skate_rim_height_mm", self.skate_rim_height_mm),
            ("skate_rim_width_mm", self.skate_rim_width_mm),
            ("skate_label_depth_mm", self.skate_label_depth_mm),
        ] {
            c(v >= 0.0, &format!("{name} cannot be negative"))?;
        }
        Ok(())
    }
}

/// Python's mm_to_px: at least one pixel, rounded up.
pub fn mm_to_px(mm: f64, pixel_mm: f64) -> i32 {
    ((mm / pixel_mm).ceil() as i32).max(1)
}
