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
}

#[derive(Debug)]
pub struct Unit {
    pub object_id: u32,
    pub faction: Faction,
    pub object: WorldObject,
    pub local_visibility: Option<Visibility>,
    pub weapon_mode: Option<&'static str>,
    pub native_control: Option<NativeCapabilities>,
    pub target_kind: Option<TargetUnitKind>,
    pub containment: Option<Containment>,
    pub container_id: Option<u32>,
    pub can_unload: bool,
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
    pub production: Option<Vec<ProductionItem>>,
    pub options: &'static [ProductionOption],
    pub unavailable_options: Vec<(u32, String)>,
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
    pub abilities: &'static [Ability],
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
