//! Game discovery, match observation, sound control and player input.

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

pub use catalogs::buildings::ALLIED_REFINERY;
pub use catalogs::initialize_catalog;
pub use catalogs::units::can_target_kamikaze;
pub use model::{
    ATTACK_DOG, AbilityTarget, Building, BuildingControl, Clearance, Containment, EnemyUnits,
    Faction, Health, InputError, LocalMatch, MapLandmarks, MapTerrain, MatchUnits, MoveMode,
    NativeCapabilities, Observation, Power, ProductionItem, ProductionOffer, ProductionOption,
    ProductionOrder, Protocol, ProtocolState, RouteMode, SoundOutput, SoundStatus, Stance,
    StructuresSnapshot, TargetKind, TargetUnitKind, Unit, UnitOrder, UnitPose, UnitSnapshot,
    UpgradeRequirement, Visibility, WeaponState, WorldObject, alternate_weapon_label, attack_range,
    attack_target_range,
};
#[cfg(windows)]
pub use platform::windows::{
    dock::{DockedGame, WindowLayout},
    input::WindowHealth,
    process::{DetectedGame, ProcessMetrics, find_game},
};
#[cfg(windows)]
pub use profiles::steam_tuc_112::build_info::BuildSupport;
#[cfg(windows)]
pub use session::GameInspection;
