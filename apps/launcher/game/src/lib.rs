//! Game discovery, match observation, sound control and player input.

#[cfg(any(windows, test))]
mod catalogs;
#[cfg(any(windows, test))]
mod memory;
mod model;
#[cfg(windows)]
mod platform;
#[cfg(any(windows, test))]
mod profiles;
#[cfg(windows)]
mod session;

#[cfg(windows)]
pub use model::ProductionOption;
pub use model::{ATTACK_DOG, attack_range};
pub use model::{AbilityTarget, ProductionOrder, Stance, TargetKind, TargetUnitKind, UnitOrder};
#[cfg(windows)]
pub use model::{
    Building, BuildingControl, Containment, EnemyUnits, Faction, Health, InputError, LocalMatch,
    MapLandmarks, MapTerrain, MatchUnits, NativeCapabilities, Observation, Power, ProductionItem,
    Protocol, ProtocolState, SoundOutput, SoundStatus, StructuresSnapshot, Unit, UnitSnapshot,
    Visibility, WorldObject,
};
#[cfg(windows)]
pub use platform::windows::{
    input::WindowHealth,
    process::{DetectedGame, ProcessMetrics, find_game},
};
#[cfg(windows)]
pub use profiles::steam_tuc_112::build_info::BuildSupport;
#[cfg(windows)]
pub use session::GameInspection;
