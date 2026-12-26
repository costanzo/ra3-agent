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
    SelectProtocol { protocol_id: u32 },
    ActivateProtocol { protocol_id: u32 },
    Evacuate { unit_id: String },
}

#[cfg(test)]
mod tests {
    use super::Action;

    #[test]
    fn hud_accepts_ids_and_rejects_pixel_fallbacks() {
        let parse = axum::Json::<Action>::from_bytes;
        assert!(parse(br#"{"type":"evacuate","unitId":"42"}"#).is_ok());
        assert!(parse(br#"{"type":"activate_protocol","protocolId":1}"#).is_ok());
        assert!(parse(br#"{"type":"select_protocol","protocolId":3714862171}"#).is_ok());
        assert!(parse(br#"{"type":"select_protocol","protocolId":1,"unitId":3}"#).is_err());
        assert!(parse(br#"{"type":"evacuate","unitId":"42","selection":{"x":1,"y":2}}"#).is_err());
        assert!(parse(br#"{"type":"evacuate","unitId":"42","button":{"x":1,"y":2}}"#).is_err());
        assert!(
            parse(br#"{"type":"activate_protocol","protocolId":1,"button":{"x":1,"y":2}}"#)
                .is_err()
        );
    }
}
