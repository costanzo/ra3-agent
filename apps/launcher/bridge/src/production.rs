use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Order {
    pub match_id: Uuid,
    pub building_id: String,
    pub action: Action,
}

#[derive(Debug, Deserialize, PartialEq)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Action {
    Sell,
    Repair { enabled: bool },
    Train { type_id: String },
    TrainFive { type_id: String },
    Build { type_id: String },
    Place { type_id: String, position: Position },
    Pause { item_id: Uuid },
    Resume { item_id: Uuid },
    Cancel { item_id: Uuid },
}

#[derive(Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Position {
    pub x: f32,
    pub y: f32,
    pub z: f32,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum QueueState {
    Queued,
    Producing,
    Paused,
    WaitingForFunds,
    #[cfg(windows)]
    ReadyToPlace,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrainingOption {
    pub type_id: std::borrow::Cow<'static, str>,
    pub name: &'static str,
    pub cost: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub structure: Option<bool>,
}

pub fn command_error(reason: crate::control::Reason) -> crate::orders::Error {
    use crate::{control::Reason, orders::Error};

    match reason {
        Reason::InvalidHost => Error::InvalidHost,
        Reason::InvalidRequest => Error::InvalidRequest,
        Reason::UnsupportedSource => Error::UnsupportedSource,
        #[cfg(windows)]
        Reason::MatchChanged => Error::MatchChanged,
        #[cfg(windows)]
        Reason::SnapshotUnavailable => Error::SnapshotUnavailable,
        #[cfg(windows)]
        Reason::UnitUnavailable => Error::BuildingUnavailable,
        #[cfg(windows)]
        Reason::InputBusy => Error::InputBusy,
        #[cfg(windows)]
        Reason::CommandUnsupportedMatch => Error::CommandUnsupportedMatch,
        #[cfg(windows)]
        Reason::CommandRejected | Reason::TargetUnavailable => Error::CommandRejected,
        #[cfg(windows)]
        Reason::CommandUnconfirmed => Error::CommandUnconfirmed,
        #[cfg(windows)]
        _ => Error::CommandUnavailable,
    }
}
