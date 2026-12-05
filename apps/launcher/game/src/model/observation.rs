use super::{Power, StructuresSnapshot, Unit, UnitSnapshot};
use std::io;

#[derive(Debug)]
pub enum Observation {
    Menu,
    Loading,
    InMatch {
        player: LocalMatch,
        color: Option<u32>,
        credits: Option<i32>,
        power: Option<Power>,
        protocol_points: Option<u32>,
        units: Option<io::Result<MatchUnits>>,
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
    pub credits: Option<i32>,
    pub power: Option<Power>,
    pub protocol_points: Option<u32>,
    pub units: UnitSnapshot,
}

#[derive(Debug)]
pub struct EnemyUnits {
    pub id: u32,
    pub color: Option<u32>,
    pub unit_count: u32,
    pub units: Vec<Unit>,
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
