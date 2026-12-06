use super::control::ClientPoint;
use serde::Deserialize;
use uuid::Uuid;

#[derive(Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Order {
    pub match_id: Uuid,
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
    ActivateProtocol {
        protocol_id: u32,
        button: Option<ClientPoint>,
    },
    Evacuate {
        unit_id: String,
        selection: Option<ClientPoint>,
        button: Option<ClientPoint>,
    },
}
