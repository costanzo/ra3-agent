use serde::Deserialize;
use std::num::NonZeroU32;
use uuid::Uuid;

#[derive(Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Order {
    #[serde(with = "uuid::serde::hyphenated")]
    pub match_id: Uuid,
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
    SelectProtocol {
        #[serde(deserialize_with = "super::orders::integer")]
        protocol_id: NonZeroU32,
    },
    ActivateProtocol {
        #[serde(deserialize_with = "super::orders::integer")]
        protocol_id: NonZeroU32,
    },
}

#[cfg(test)]
#[test]
fn player_accepts_only_protocol_orders() {
    let parse = axum::Json::<Action>::from_bytes;
    assert!(parse(br#"{"type":"activate_protocol","protocolId":1}"#).is_ok());
    assert!(parse(br#"{"type":"select_protocol","protocolId":3714862171}"#).is_ok());
    assert!(parse(br#"{"type":"select_protocol","protocolId":4294967295.0}"#).is_ok());
    assert!(parse(br#"{"type":"select_protocol","protocolId":4294967296}"#).is_err());
    assert!(parse(br#"{"type":"select_protocol","protocolId":1.5}"#).is_err());
    assert!(parse(br#"{"type":"select_protocol","protocolId":0}"#).is_err());
    assert!(parse(br#"{"type":"select_protocol","protocolId":1,"unitId":3}"#).is_err());
    assert!(parse(br#"{"type":"evacuate","unitId":"42"}"#).is_err());
    assert!(
        parse(br#"{"type":"activate_protocol","protocolId":1,"button":{"x":1,"y":2}}"#).is_err()
    );
}
