use super::{production, unit_command};
use serde::Serialize;
use time::OffsetDateTime;
use uuid::Uuid;

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    Native,
    Demo,
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GamePhase {
    WaitingForGame,
    Unknown,
    Menu,
    Loading,
    InMatch,
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BuildSupport {
    Unknown,
    Supported,
    #[cfg(any(windows, test))]
    Unsupported,
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SnapshotState {
    Pending,
    Fresh,
    Stale,
}

#[derive(Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CaptureHealth {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    pub window: WindowState,
    pub capture: CaptureState,
    pub poll_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub metrics_at_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cpu_time_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub working_set_bytes: Option<u64>,
}

#[derive(Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum WindowState {
    #[default]
    Unknown,
    #[cfg(windows)]
    NoVisibleWindow,
    #[cfg(windows)]
    Responsive,
    #[cfg(any(windows, test))]
    Unresponsive,
}

#[derive(Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum CaptureState {
    #[default]
    Unavailable,
    #[cfg(any(windows, test))]
    Observed,
    #[cfg(any(windows, test))]
    WindowUnresponsive,
    #[cfg(any(windows, test))]
    ReadFailed,
}

#[derive(Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) capture_health: Option<CaptureHealth>,
    pub(crate) source: Source,
    pub(crate) game_build: Option<String>,
    pub(crate) build_support: BuildSupport,
    pub(crate) game_phase: GamePhase,
    pub(crate) snapshot_state: SnapshotState,
    pub(crate) match_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) local_player_id: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) local_player_credits: Option<i32>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub(crate) match_id: Uuid,
    pub(crate) sequence: u64,
    #[serde(with = "time::serde::rfc3339")]
    pub(crate) captured_at: OffsetDateTime,
    pub(crate) freshness: SnapshotState,
    #[serde(flatten)]
    pub(crate) telemetry: Telemetry,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MatchMap {
    pub match_id: Uuid,
    pub terrain: Terrain,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Terrain {
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub step: u32,
    pub columns: u32,
    pub rows: u32,
    pub water_height: Option<f32>,
    pub elevations: Vec<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub landmarks: Option<Landmarks>,
}

impl Terrain {
    pub(crate) fn elevation_at(&self, x: f32, y: f32) -> Option<f32> {
        let step = self.step as f32;
        let (width, height) = (self.width as f32, self.height as f32);
        if !(0.0..=width).contains(&x)
            || !(0.0..=height).contains(&y)
            || step == 0.0
            || self.columns < 2
            || self.rows < 2
        {
            return None;
        }
        // The last row and column can be closer than one full sample step.
        let i = ((x / step).floor() as u32).min(self.columns - 2);
        let j = ((y / step).floor() as u32).min(self.rows - 2);
        let left = i as f32 * step;
        let bottom = j as f32 * step;
        let dx = (x - left) / step.min(width - left);
        let dy = (y - bottom) / step.min(height - bottom);
        let row = |index: u32| -> Option<f32> {
            let start = index as usize * self.columns as usize + i as usize;
            Some(self.elevations.get(start)? * (1.0 - dx) + self.elevations.get(start + 1)? * dx)
        };
        let height = row(j)? * (1.0 - dy) + row(j + 1)? * dy;
        height.is_finite().then_some(height)
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Landmarks {
    starts: Vec<StartPoint>,
    pub(crate) ore_nodes: Vec<OreNode>,
}

#[derive(Clone, Serialize)]
struct StartPoint {
    slot: u8,
    x: f32,
    y: f32,
}

#[derive(Clone, Serialize)]
pub(crate) struct OreNode {
    pub(crate) x: f32,
    pub(crate) y: f32,
    pub(crate) angle: f32,
}

#[cfg(any(windows, test))]
impl From<ra3_agent_game::MapTerrain> for Terrain {
    fn from(terrain: ra3_agent_game::MapTerrain) -> Self {
        Self {
            name: terrain.name,
            width: terrain.width,
            height: terrain.height,
            step: terrain.step,
            columns: terrain.columns,
            rows: terrain.rows,
            water_height: terrain.water_height,
            elevations: terrain.elevations,
            landmarks: terrain.landmarks.map(|data| Landmarks {
                starts: data
                    .starts
                    .into_iter()
                    .map(|(slot, [x, y])| StartPoint { slot, x, y })
                    .collect(),
                ore_nodes: data
                    .ore_nodes
                    .into_iter()
                    .map(|([x, y], angle)| OreNode { x, y, angle })
                    .collect(),
            }),
        }
    }
}

#[derive(Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Telemetry {
    #[serde(flatten)]
    pub local: PlayerTelemetry,
    pub allies: Option<Vec<PlayerTelemetry>>,
    pub enemies: Option<Vec<EnemyTelemetry>>,
    pub map_building_count: u32,
    pub map_buildings: Vec<Building>,
}

#[derive(Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerTelemetry {
    pub player: Player,
    pub unit_count: u32,
    pub units: Vec<Unit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unit_roster: Option<Vec<UnitIdentity>>,
    pub building_count: u32,
    pub buildings: Vec<Building>,
}

#[derive(Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnitIdentity {
    pub observation_id: String,
    pub type_id: String,
    pub name: &'static str,
    pub faction: Faction,
}

#[derive(Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnemyTelemetry {
    pub player_id: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub faction: Option<Faction>,
    pub unit_count: u32,
    pub units: Vec<Unit>,
    pub building_count: u32,
    pub buildings: Vec<Building>,
}

#[derive(Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Player {
    pub id: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub faction: Option<Faction>,
    pub credits: Option<i32>,
    pub power: Option<Power>,
    pub protocol_points: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub protocols: Option<Vec<Protocol>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub selectable_protocols: Option<Vec<u32>>,
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Faction {
    Allies,
    Soviet,
    Japan,
}

#[derive(Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Protocol {
    pub id: u32,
    pub name: &'static str,
    pub state: ProtocolState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cooldown_seconds: Option<u32>,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ProtocolState {
    Active,
    Passive,
    #[cfg(any(windows, test))]
    Superseded,
    CoolingDown,
}

#[derive(Clone, PartialEq, Serialize)]
pub struct Power {
    pub generated: u32,
    pub consumed: u32,
}

#[derive(Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Unit {
    #[serde(flatten)]
    pub object: WorldObject,
    #[serde(flatten)]
    pub pose: Option<UnitPose>,
    pub weapon_mode: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub containment: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unload_container_id: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_visibility: Option<Visibility>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub observation_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub faction: Option<Faction>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub native_id: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_id: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_kind: Option<TargetUnitKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub native_control: Option<unit_command::NativeCapabilities>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub control: Option<unit_command::Capabilities>,
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnitPose {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub facing: Option<f32>,
    pub over_water: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub submerged: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub airborne: Option<bool>,
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Visibility {
    Visible,
    Hidden,
    Unknown,
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TargetUnitKind {
    Infantry,
    Vehicle,
    Aircraft,
}

impl From<TargetUnitKind> for ra3_agent_game::TargetUnitKind {
    fn from(kind: TargetUnitKind) -> Self {
        match kind {
            TargetUnitKind::Infantry => Self::Infantry,
            TargetUnitKind::Vehicle => Self::Vehicle,
            TargetUnitKind::Aircraft => Self::Aircraft,
        }
    }
}

#[derive(Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Building {
    #[serde(flatten)]
    pub object: WorldObject,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub structure_ready: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub weapon_mode: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_visibility: Option<Visibility>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instance_id: Option<String>,
    pub production: Option<Vec<ProductionItem>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trainable: Option<Vec<production::TrainingOption>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub native_control: Option<BuildingControl>,
}

#[derive(Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildingControl {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clearance: Option<&'static str>,
    pub can_sell: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repairing: Option<bool>,
}

#[derive(Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductionItem {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<Uuid>,
    pub type_id: String,
    pub name: Option<&'static str>,
    pub progress: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state: Option<production::QueueState>,
}

#[derive(Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorldObject {
    pub type_id: String,
    pub name: String,
    pub position: Position,
    pub health: Option<Health>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub veterancy: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shrunk: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub no_attack: Option<bool>,
}

#[derive(Clone, PartialEq, Serialize)]
pub struct Health {
    pub current: f32,
    pub max: f32,
}

#[derive(Clone, PartialEq, Serialize)]
pub struct Position {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum MissingReason {
    WaitingForGame,
    #[cfg(any(windows, test))]
    UnsupportedBuild,
    CaptureUnavailable,
    NotInMatch,
    WaitingForSample,
}
