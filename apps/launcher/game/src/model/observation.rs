use super::{Power, StructuresSnapshot, Unit, UnitSnapshot};
use std::io;

#[derive(Debug)]
pub enum Observation {
    Menu,
    Loading,
    InMatch {
        player: LocalMatch,
        color: Option<u32>,
        faction: Option<Faction>,
        credits: Option<i32>,
        power: Option<Power>,
        protocol_points: Option<u32>,
        protocols: Option<Vec<Protocol>>,
        selectable_protocols: Option<Vec<u32>>,
        /// An incomplete unit scan does not invalidate the verified match identity.
        units: io::Result<MatchUnits>,
    },
}

#[derive(Debug)]
pub struct MatchUnits {
    pub local: UnitSnapshot,
    pub allies: Option<Vec<AllyUnits>>,
    pub enemies: Option<Vec<EnemyUnits>>,
    pub map_structures: StructuresSnapshot,
}

#[derive(Debug)]
pub struct AllyUnits {
    pub id: u32,
    pub color: Option<u32>,
    pub faction: Option<Faction>,
    pub credits: Option<i32>,
    pub power: Option<Power>,
    pub protocol_points: Option<u32>,
    pub protocols: Option<Vec<Protocol>>,
    pub units: UnitSnapshot,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Protocol {
    pub id: u32,
    pub name: &'static str,
    pub state: ProtocolState,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProtocolState {
    Active,
    Passive,
    Superseded,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Faction {
    Allies,
    Soviet,
    Japan,
}

#[derive(Debug)]
pub struct EnemyUnits {
    pub id: u32,
    pub color: Option<u32>,
    pub faction: Option<Faction>,
    pub unit_count: u32,
    pub units: Vec<Unit>,
    pub structures: StructuresSnapshot,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LocalMatch {
    pub player_id: u32,
    pub(crate) game_logic: usize,
    pub(crate) script_engine: usize,
    pub(crate) context: usize,
    pub(crate) player: usize,
    pub(crate) team: usize,
    pub(crate) map_path: Vec<u8>,
}
