use super::{Ability, Faction, Stance, TargetUnitKind};

#[derive(Debug, Default)]
pub struct UnitSnapshot {
    pub unit_count: u32,
    pub units: Vec<Unit>,
    pub unit_roster: Vec<UnitIdentity>,
    pub structures: StructuresSnapshot,
}

#[derive(Debug)]
pub struct UnitIdentity {
    pub object_id: u32,
    pub template_hash: u32,
    pub name: &'static str,
    pub faction: Faction,
}

#[derive(Debug)]
pub struct WorldObject {
    pub template_hash: u32,
    pub name: &'static str,
    pub position: [f32; 3],
    pub health: Option<Health>,
    /// Promotions from zero through three, when the experience tracker was verified.
    pub veterancy: Option<u8>,
    pub shrunk: Option<bool>,
    pub no_attack: Option<bool>,
}

#[derive(Debug)]
pub struct Unit {
    pub object_id: u32,
    pub faction: Faction,
    pub object: WorldObject,
    pub pose: Option<UnitPose>,
    pub local_visibility: Option<Visibility>,
    pub weapon_mode: Option<&'static str>,
    pub native_control: Option<NativeCapabilities>,
    pub target_kind: Option<TargetUnitKind>,
    pub containment: Option<Containment>,
    pub container_id: Option<u32>,
    pub can_unload: bool,
}

/// Current, uncontained unit. Never reconstructed from movement or weapon labels.
#[derive(Clone, Copy, Debug)]
pub struct UnitPose {
    /// World-space body angle in radians. Independent of turret aim and velocity.
    pub facing: Option<f32>,
    pub over_water: bool,
    /// SUBMERGED applies to submarine templates only.
    pub submerged: Option<bool>,
    /// Air-target classification, not a measurement of altitude.
    pub airborne: Option<bool>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Containment {
    Transported,
    Garrisoned,
}

#[derive(Debug)]
pub struct Building {
    pub object_id: u32,
    pub object: WorldObject,
    pub local_visibility: Option<Visibility>,
    pub weapon_mode: Option<&'static str>,
    /// Local completion state used for construction prerequisites, independent of production.
    pub structure_ready: Option<bool>,
    pub production: Option<Vec<ProductionItem>>,
    pub options: Vec<ProductionOffer>,
    pub control: Option<BuildingControl>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Visibility {
    Visible,
    Hidden,
}

#[derive(Debug)]
pub struct BuildingControl {
    pub clearance: Option<Clearance>,
    pub can_sell: bool,
    pub repairing: Option<bool>,
    pub can_unload: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Clearance {
    Available,
    Researching,
    Unlocked,
}

#[derive(Debug, Default)]
pub struct StructuresSnapshot {
    pub count: u32,
    pub buildings: Vec<Building>,
}

#[derive(Clone, Copy, Debug)]
pub struct Health {
    pub current: f32,
    pub max: f32,
}

#[derive(Debug)]
pub struct ProductionItem {
    pub template_hash: u32,
    pub name: Option<&'static str>,
    pub progress: Option<f32>,
    pub active: bool,
    pub paused: bool,
    pub ready_to_place: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Power {
    pub generated: u32,
    pub consumed: u32,
}

#[derive(Clone, Copy, Debug)]
pub struct NativeCapabilities {
    pub direct_attack: bool,
    pub stance: Option<Stance>,
    pub mode: Option<NativeMode>,
    pub abilities: &'static [Ability<'static>],
}

#[derive(Clone, Copy, Debug)]
pub struct NativeMode {
    pub alternate: bool,
    pub next_label: &'static str,
}

#[derive(Clone, Copy, Debug)]
pub struct ProductionOption {
    pub template_hash: u32,
    pub base_cost: i32,
    pub structure: bool,
}

/// One local producer's observations for an option in the static catalog.
#[derive(Debug)]
pub struct ProductionOffer {
    pub option: ProductionOption,
    pub producer_ready: Option<bool>,
    pub upgrade: UpgradeRequirement,
    pub missing_structures: Vec<u32>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum UpgradeRequirement {
    NotRequired,
    Met,
    Missing(&'static str),
    Unknown,
}

impl ProductionOffer {
    /// Preserve the original first-error text for existing Bridge clients.
    pub fn disabled_reason(&self) -> Option<String> {
        match self.producer_ready {
            Some(false) => return Some("生产建筑尚未就绪".into()),
            None => return Some("生产建筑状态暂不可读".into()),
            Some(true) => {}
        }
        match self.upgrade {
            UpgradeRequirement::Missing(label) => return Some(label.into()),
            UpgradeRequirement::Unknown => return Some("科技状态暂不可读".into()),
            _ => {}
        }
        self.missing_structures.first().map(|&id| {
            let name = crate::catalogs::buildings::name(id).unwrap_or("前置建筑");
            format!("需要{name}")
        })
    }
}
