use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Order {
    pub match_id: Uuid,
    pub building_id: String,
    pub action: Action,
}

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Action {
    Train { type_id: String },
    Pause { item_id: Uuid },
    Resume { item_id: Uuid },
    Cancel { item_id: Uuid },
}

#[derive(Serialize)]
pub struct Receipt {
    pub sequence: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Error {
    InvalidHost,
    InvalidRequest,
    UnsupportedSource,
    MatchChanged,
    SnapshotUnavailable,
    BuildingUnavailable,
    UnitUnavailable,
    QueueChanged,
    QueueFull,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum QueueState {
    Queued,
    Producing,
    Paused,
    WaitingForFunds,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrainingOption {
    pub type_id: &'static str,
    pub name: &'static str,
    pub cost: i32,
}
