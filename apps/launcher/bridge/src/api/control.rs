use super::unit_command::{Direction, MoveTarget};
use crate::commands::Input;
use ra3_agent_game::{Click, UnitOrder};
use serde::Deserialize;
use uuid::Uuid;

#[derive(Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ClientPoint {
    x: u16,
    y: u16,
}

impl ClientPoint {
    pub(crate) fn left(self) -> Click {
        Click::Left(self.x, self.y)
    }

    fn right(self) -> Click {
        Click::Right(self.x, self.y)
    }
}

#[derive(Deserialize)]
#[serde(untagged)]
pub enum Command {
    Client(ClientCommand),
    MoveUnit(MoveUnitCommand),
}

impl Command {
    pub fn input(self) -> (Uuid, Input) {
        match self {
            Self::Client(command) => command.input(),
            Self::MoveUnit(command) => command.input(),
        }
    }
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ClientCommand {
    match_id: Uuid,
    unit: ClientPoint,
    action: UnitAction,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
enum UnitAction {
    Attack {
        target: ClientPoint,
    },
    UseAbility {
        button: ClientPoint,
        target: Option<ClientPoint>,
    },
}

impl ClientCommand {
    fn input(self) -> (Uuid, Input) {
        let mut clicks = vec![self.unit.left()];
        match self.action {
            UnitAction::Attack { target } => {
                clicks.push(target.right());
            }
            UnitAction::UseAbility { button, target } => {
                clicks.push(button.left());
                clicks.extend(target.map(ClientPoint::left));
            }
        }
        (self.match_id, Input::Clicks(clicks))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Build {
    match_id: Uuid,
    producer: ClientPoint,
    action: ProductionAction,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
enum ProductionAction {
    Train {
        button: ClientPoint,
    },
    QueueStructure {
        button: ClientPoint,
    },
    ResearchUpgrade {
        button: ClientPoint,
    },
    PlaceStructure {
        button: ClientPoint,
        target: ClientPoint,
    },
}

impl Build {
    pub fn input(self) -> (Uuid, Input) {
        let mut clicks = vec![self.producer.left()];
        match self.action {
            ProductionAction::Train { button }
            | ProductionAction::QueueStructure { button }
            | ProductionAction::ResearchUpgrade { button } => clicks.push(button.left()),
            ProductionAction::PlaceStructure { button, target } => {
                clicks.extend([button.left(), target.left()]);
            }
        }
        (self.match_id, Input::Clicks(clicks))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moves_by_unit_id_without_sending_clicks() {
        let payload = br#"{"matchId":"00000000-0000-0000-0000-000000000000","unitMove":{"unitId":42,"direction":"up"}}"#;
        let axum::Json(request) = axum::Json::<Command>::from_bytes(payload).unwrap();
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
            axum::Json::<Command>::from_bytes(json.as_bytes())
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
    fn attacks_with_a_right_click_after_selecting_the_unit() {
        let request = Command::Client(ClientCommand {
            match_id: Uuid::nil(),
            unit: ClientPoint { x: 10, y: 20 },
            action: UnitAction::Attack {
                target: ClientPoint { x: 30, y: 40 },
            },
        });
        assert_eq!(
            request.input().1,
            Input::Clicks(vec![Click::Left(10, 20), Click::Right(30, 40)])
        );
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
        assert!(axum::Json::<Command>::from_bytes(payload).is_err());
    }

    #[test]
    fn clicks_the_producer_and_the_build_button_before_placement() {
        let request = Build {
            match_id: Uuid::nil(),
            producer: ClientPoint { x: 10, y: 20 },
            action: ProductionAction::PlaceStructure {
                button: ClientPoint { x: 90, y: 10 },
                target: ClientPoint { x: 30, y: 40 },
            },
        };
        assert_eq!(
            request.input().1,
            Input::Clicks(vec![
                Click::Left(10, 20),
                Click::Left(90, 10),
                Click::Left(30, 40)
            ])
        );
    }
}
