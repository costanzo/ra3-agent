//! Shared command states and action identifiers used by Rust and the callback.

pub(super) const PAGE: usize = 4096;
pub(super) const IDLE: u32 = 0;
pub(super) const READY: u32 = 1;
pub(super) const RUNNING: u32 = 2;
pub(super) const ACCEPTED: u32 = 3;
pub(super) const REJECTED: u32 = 4;
pub(super) const EXPIRED: u32 = 5;
pub(super) const EXPIRY_MS: u32 = 1250;
pub(super) const MOVE: u32 = 0;
pub(super) const SET_STANCE: u32 = 1;
pub(super) const SET_MODE: u32 = 2;
pub(super) const POWER_ON_SELF: u32 = 3;
pub(super) const POWER_ON_LOCATION: u32 = 4;
pub(super) const POWER_ON_OBJECT: u32 = 5;
pub(super) const UNLOAD: u32 = 6;
pub(super) const QUEUE_PRODUCTION: u32 = 7;
pub(super) const PLACE_STRUCTURE: u32 = 8;
pub(super) const SELL: u32 = 9;
pub(super) const SET_REPAIR: u32 = 10;
pub(super) const ATTACK: u32 = 11;

// Steam 1.12 player order, distinct from our internal PLACE_STRUCTURE.
pub(super) const PLAYER_PLACE_STRUCTURE: u32 = 521;
