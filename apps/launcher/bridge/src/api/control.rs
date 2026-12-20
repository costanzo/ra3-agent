use super::unit_command::{Direction, MoveTarget};
use crate::commands::Input;
use ra3_agent_game::UnitOrder;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CameraFocus {
    pub match_id: Uuid,
    pub target: MoveTarget,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MoveUnitCommand {
    match_id: Uuid,
    unit_move: MoveUnit,
}

impl MoveUnitCommand {
    pub fn input(self) -> (Uuid, Input) {
        let (unit_id, order) = match self.unit_move {
            MoveUnit::Step { unit_id, direction } => {
                (unit_id, UnitOrder::Move(direction.world_step()))
            }
            // The command validator fills in the elevation from the active match.
            MoveUnit::Destination { unit_id, target } => {
                (unit_id, UnitOrder::MoveTo([target.x, target.y, 0.0]))
            }
        };
        (self.match_id, Input::Unit { unit_id, order })
    }
}

#[derive(Debug, Deserialize, PartialEq)]
#[serde(untagged, rename_all_fields = "camelCase", deny_unknown_fields)]
pub enum MoveUnit {
    Step { unit_id: u32, direction: Direction },
    Destination { unit_id: u32, target: MoveTarget },
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moves_by_unit_id_without_sending_clicks() {
        let payload = br#"{"matchId":"00000000-0000-0000-0000-000000000000","unitMove":{"unitId":42,"direction":"up"}}"#;
        let axum::Json(request) = axum::Json::<MoveUnitCommand>::from_bytes(payload).unwrap();
        assert_eq!(
            request.input(),
            (
                Uuid::nil(),
                Input::Unit {
                    unit_id: 42,
                    order: UnitOrder::Move([0, 100])
                },
            )
        );
    }

    #[test]
    fn accepts_only_one_movement_shape() {
        let parse = |fields: &str| {
            let json = format!(
                r#"{{"matchId":"00000000-0000-0000-0000-000000000000","unitMove":{{"unitId":42,{fields}}}}}"#
            );
            axum::Json::<MoveUnitCommand>::from_bytes(json.as_bytes())
        };
        let command = parse(r#""target":{"x":1200.5,"y":200}"#).unwrap().0;
        assert_eq!(
            command.input().1,
            Input::Unit {
                unit_id: 42,
                order: UnitOrder::MoveTo([1200.5, 200., 0.])
            }
        );
        assert!(parse(r#""direction":"up","target":{"x":1,"y":2}"#).is_err());
        assert!(parse(r#""target":{"x":1,"y":2,"z":3}"#).is_err());
        assert!(parse(r#""target":{"x":1}"#).is_err());
    }

    #[test]
    fn rejects_mouse_movement_requests() {
        let payload = br#"{
            "matchId": "00000000-0000-0000-0000-000000000000",
            "screenMove": {
                "unit": { "x": -800, "y": 240 },
                "target": { "x": -600, "y": 340 }
            }
        }"#;
        assert!(axum::Json::<MoveUnitCommand>::from_bytes(payload).is_err());
    }

    #[test]
    fn rejects_legacy_pixel_orders() {
        let command = br#"{"matchId":"00000000-0000-0000-0000-000000000000","unit":{"x":10,"y":20},"action":{"type":"attack","target":{"x":30,"y":40}}}"#;
        assert!(axum::Json::<MoveUnitCommand>::from_bytes(command).is_err());
        let build = br#"{"matchId":"00000000-0000-0000-0000-000000000000","producer":{"x":10,"y":20},"action":{"type":"train","button":{"x":90,"y":10}}}"#;
        assert!(axum::Json::<crate::api::production::Order>::from_bytes(build).is_err());
    }
}
