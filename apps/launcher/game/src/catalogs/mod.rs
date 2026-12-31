//! One immutable catalog per launcher process. Live observations never mutate the definitions.
use std::{collections::HashMap, sync::LazyLock};

#[cfg(any(windows, test))]
pub(crate) mod abilities;
pub(crate) mod buildings;
mod loader;
#[cfg(any(windows, test))]
pub(crate) mod production;
pub(crate) mod protocols;
#[cfg(test)]
mod tests;
pub(crate) mod units;

use buildings::BuildingDefinition;
use protocols::ProtocolDefinition;
use units::UnitDefinition;

#[derive(Default)]
struct GameCatalog<'a> {
    units: HashMap<u32, UnitDefinition<'a>>,
    buildings: HashMap<u32, BuildingDefinition<'a>>,
    variants: HashMap<u32, u32>,
    requires: HashMap<u32, Vec<u32>>,
    upgrades: HashMap<u32, (Vec<u32>, &'a str)>,
    protocols: HashMap<u32, ProtocolDefinition<'a>>,
    opening: Vec<u32>,
}

// Each pair distinguishes the base order limit from the XML weapon reach.
pub(crate) struct WeaponLimits {
    pub ground: (u32, u32),
    pub air: Option<(u32, u32)>,
    pub minimum: u32,
    pub air_only: bool,
    pub vehicle: bool,
    pub heroic_range: f64,
    pub shrunk_range: f64,
}

const GAME: &str = include_str!("../../../../../game-data/catalog/game-catalog.json");
const WEAPONS: &str = include_str!("../../../../../game-data/catalog/weapon-catalog.json");
static CATALOG: LazyLock<Result<GameCatalog<'static>, String>> = LazyLock::new(|| {
    // The typed source owns decoded names and labels. Observations borrow them
    // without allocating or copying strings for each unit on each frame.
    static SOURCE: LazyLock<Result<loader::Source, String>> =
        LazyLock::new(|| loader::Source::parse(GAME));
    SOURCE.as_ref().map_err(Clone::clone)?.index(WEAPONS)
});

/// Validate both embedded files before binding the Bridge socket.
pub fn initialize_catalog() -> Result<(), &'static str> {
    CATALOG.as_ref().map(|_| ()).map_err(String::as_str)
}

fn catalog() -> &'static GameCatalog<'static> {
    CATALOG.as_ref().expect("invalid embedded game catalog")
}

pub(crate) fn weapon_limits(id: u32, alternate: bool) -> Option<&'static WeaponLimits> {
    let unit = catalog().units.get(&id)?;
    if alternate && unit.mode.is_some() {
        unit.alternate.as_ref()
    } else {
        unit.primary.as_ref()
    }
}

pub(crate) fn alternate_weapon_label(id: u32) -> Option<&'static str> {
    let unit = catalog().units.get(&id)?;
    unit.primary.as_ref()?;
    Some(unit.mode.as_ref()?.alternate)
}

impl crate::model::ProductionOption {
    pub fn name(self) -> Option<&'static str> {
        if self.structure {
            buildings::name(self.template_hash)
        } else {
            units::name(self.template_hash)
        }
    }
}
