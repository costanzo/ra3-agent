//! Game discovery, match observation, sound control and player input.

mod allied_abilities;
#[cfg(windows)]
mod build_info;
#[cfg(any(windows, test))]
mod building_catalog;
#[cfg(any(windows, test))]
mod credits;
mod input;
#[cfg(any(windows, test))]
mod object_details;
#[cfg(any(windows, test))]
mod players;
#[cfg(windows)]
mod process;
#[cfg(any(windows, test))]
mod production_catalog;
#[cfg(windows)]
mod sound;
#[cfg(any(windows, test))]
mod steam;
#[cfg(any(windows, test))]
mod unit_catalog;
#[cfg(any(windows, test))]
mod unit_modes;
#[cfg(windows)]
mod unit_move;
mod unit_orders;
#[cfg(any(windows, test))]
mod units;

pub use allied_abilities::{AbilityTarget, TargetKind, TargetUnitKind};
#[cfg(windows)]
pub use build_info::BuildSupport;
pub use input::Click;
#[cfg(windows)]
pub use input::{InputError, InputFailure};
#[cfg(windows)]
pub use object_details::{Health, ProductionItem};
#[cfg(windows)]
pub use players::Power;
#[cfg(windows)]
pub use process::{DetectedGame, GameInspection, find_game};
#[cfg(windows)]
pub use production_catalog::ProductionOption;
#[cfg(windows)]
pub use sound::{SoundOutput, SoundStatus};
#[cfg(windows)]
pub use steam::{LocalMatch, MatchUnits, Observation};
#[cfg(windows)]
pub use unit_orders::NativeCapabilities;
pub use unit_orders::{Stance, UnitOrder};
#[cfg(windows)]
pub use units::{
    Building, BuildingControl, Containment, StructuresSnapshot, Unit, UnitSnapshot, WorldObject,
};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ProductionOrder {
    Sell,
    Repair {
        enabled: bool,
    },
    Queue {
        template_hash: u32,
        batch: bool,
    },
    Place {
        template_hash: u32,
        position: [f32; 3],
    },
}
