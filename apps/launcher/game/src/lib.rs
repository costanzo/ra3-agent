//! Game discovery, match observation and player input.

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
mod steam;
#[cfg(any(windows, test))]
mod unit_catalog;
#[cfg(any(windows, test))]
mod unit_modes;
#[cfg(any(windows, test))]
mod units;

#[cfg(windows)]
pub use build_info::BuildSupport;
pub use input::Click;
#[cfg(windows)]
pub use input::{InputError, InputFailure};
#[cfg(windows)]
pub use object_details::{Health, ProductionItem};
#[cfg(windows)]
pub use process::{DetectedGame, GameInspection, find_game};
#[cfg(windows)]
pub use steam::{LocalMatch, MatchUnits, Observation};
#[cfg(windows)]
pub use units::{Building, StructuresSnapshot, Unit, UnitSnapshot, WorldObject};
