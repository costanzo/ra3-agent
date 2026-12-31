pub use super::orders::Position;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Order {
    #[serde(with = "uuid::serde::hyphenated")]
    pub match_id: Uuid,
    #[serde(deserialize_with = "super::orders::nonempty_id")]
    pub building_id: String,
    #[serde(deserialize_with = "super::orders::object")]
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
    Rally {
        #[serde(deserialize_with = "super::unit_command::destination")]
        target: super::unit_command::MoveTarget,
    },
    UpgradeClearance {},
    Sell {},
    Repair {
        enabled: bool,
    },
    Train {
        #[serde(deserialize_with = "super::orders::nonempty_id")]
        type_id: String,
        #[serde(deserialize_with = "super::orders::integer")]
        count: TrainCount,
    },
    Build {
        #[serde(deserialize_with = "super::orders::nonempty_id")]
        type_id: String,
    },
    Place {
        #[serde(deserialize_with = "super::orders::nonempty_id")]
        type_id: String,
        #[serde(deserialize_with = "super::orders::object")]
        position: Position,
    },
    Pause {
        #[serde(with = "uuid::serde::hyphenated")]
        item_id: Uuid,
    },
    Resume {
        #[serde(with = "uuid::serde::hyphenated")]
        item_id: Uuid,
    },
    Cancel {
        #[serde(with = "uuid::serde::hyphenated")]
        item_id: Uuid,
    },
}

#[derive(Debug, PartialEq)]
pub enum TrainCount {
    One,
    Five,
}

impl TryFrom<u32> for TrainCount {
    type Error = &'static str;

    fn try_from(value: u32) -> Result<Self, Self::Error> {
        match value {
            1 => Ok(Self::One),
            5 => Ok(Self::Five),
            _ => Err("count must be 1 or 5"),
        }
    }
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum QueueState {
    Queued,
    Producing,
    Paused,
    WaitingForFunds,
    #[cfg(any(windows, test))]
    ReadyToPlace,
}

#[derive(Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrainingOption {
    pub type_id: std::borrow::Cow<'static, str>,
    pub name: &'static str,
    pub cost: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub structure: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disabled_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub requirements: Option<ProductionRequirements>,
}

#[derive(Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductionRequirements {
    pub producer_ready: Option<bool>,
    pub missing_structures: Vec<String>,
    pub upgrade: &'static str,
}
