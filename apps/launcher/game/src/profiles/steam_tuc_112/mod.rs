#[cfg(windows)]
pub(crate) mod build_info;
#[cfg(windows)]
pub(crate) mod camera;
pub(super) mod capabilities;
#[cfg(windows)]
pub(crate) mod commands;
mod credits;
mod layout;
pub(super) mod object_details;
pub(crate) mod observation;
mod players;
#[cfg(windows)]
pub(crate) mod sound;
pub(crate) mod terrain;
pub(super) mod unit_modes;
pub(super) mod units;
