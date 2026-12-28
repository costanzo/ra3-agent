use super::orders::{Position, object};
use serde::{Deserialize, Deserializer, Serialize, de::IntoDeserializer};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Order {
    #[serde(with = "uuid::serde::hyphenated")]
    pub match_id: Uuid,
    #[serde(deserialize_with = "super::orders::nonempty_id")]
    pub unit_id: String,
    #[serde(deserialize_with = "object")]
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
    Move(Movement),
    Unload {},
    Attack {
        #[serde(deserialize_with = "super::orders::integer")]
        player_id: u32,
        #[serde(deserialize_with = "super::orders::nonempty_id")]
        target_id: String,
        #[serde(deserialize_with = "variant")]
        target_type: AttackTarget,
    },
    SetStance {
        #[serde(deserialize_with = "variant")]
        stance: Stance,
    },
    SetMode {
        alternate: bool,
    },
    UseAbility {
        #[serde(deserialize_with = "super::orders::nonempty_id")]
        ability_id: String,
        #[serde(deserialize_with = "object")]
        target: AbilityTarget,
    },
}

// Only a string is a valid enum value. Serde also accepts {"guard":null} by default.
fn variant<'de, D: Deserializer<'de>, T: Deserialize<'de>>(input: D) -> Result<T, D::Error> {
    T::deserialize(String::deserialize(input)?.into_deserializer())
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AttackTarget {
    Unit,
    Building,
}

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum AbilityTarget {
    None {},
    Position(Position),
    Unit {
        #[serde(deserialize_with = "super::orders::nonempty_id")]
        target_id: String,
    },
}

#[derive(Debug, Deserialize, PartialEq)]
#[serde(untagged, deny_unknown_fields)]
pub enum Movement {
    Step {
        #[serde(deserialize_with = "variant")]
        direction: Direction,
    },
    Destination {
        #[serde(deserialize_with = "destination")]
        target: MoveTarget,
    },
}

fn destination<'de, D: Deserializer<'de>>(input: D) -> Result<MoveTarget, D::Error> {
    let point: MoveTarget<f64> = object(input)?;
    if !(0.0..=65_536.0).contains(&point.x) || !(0.0..=65_536.0).contains(&point.y) {
        return Err(serde::de::Error::custom("move destination out of bounds"));
    }
    Ok(MoveTarget {
        x: point.x as f32,
        y: point.y as f32,
    })
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct MoveTarget<T = f32> {
    pub x: T,
    pub y: T,
}

#[derive(Debug, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Direction {
    Up,
    Down,
    Left,
    Right,
}

impl Direction {
    pub fn world_step(self) -> [i32; 2] {
        match self {
            Self::Up => [0, 100],
            Self::Down => [0, -100],
            Self::Left => [-100, 0],
            Self::Right => [100, 0],
        }
    }
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Stance {
    Aggressive,
    Guard,
    HoldGround,
    HoldFire,
}

impl From<Stance> for ra3_agent_game::Stance {
    fn from(stance: Stance) -> Self {
        match stance {
            Stance::Aggressive => Self::Aggressive,
            Stance::Guard => Self::Guard,
            Stance::HoldGround => Self::HoldGround,
            Stance::HoldFire => Self::HoldFire,
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeCapabilities {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub direct_attack: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stance: Option<Stance>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode: Option<NativeMode>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub abilities: Vec<NativeAbility>,
}

#[derive(Clone, Serialize)]
pub struct NativeAbility {
    pub id: &'static str,
    pub label: &'static str,
    pub target: AbilityTargetKind,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AbilityTargetKind {
    None,
    Position,
    EnemyVehicle,
    Infantry,
}

impl From<ra3_agent_game::TargetKind> for AbilityTargetKind {
    fn from(kind: ra3_agent_game::TargetKind) -> Self {
        use ra3_agent_game::TargetKind;
        match kind {
            TargetKind::None => Self::None,
            TargetKind::Position => Self::Position,
            TargetKind::EnemyVehicle => Self::EnemyVehicle,
            TargetKind::Infantry => Self::Infantry,
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeMode {
    pub alternate: bool,
    pub next_label: &'static str,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub instance_id: String,
    pub stance: Stance,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alternate: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alternate_mode: Option<&'static str>,
}

fn native_id(id: &str) -> Result<u32, crate::commands::Reason> {
    id.parse::<u32>()
        .ok()
        .filter(|n| !matches!(*n, 0 | u32::MAX) && n.to_string() == id)
        .ok_or(crate::commands::Reason::InvalidRequest)
}

impl Order {
    pub fn into_input(self) -> Result<crate::commands::Input, crate::commands::Reason> {
        use crate::commands::Input;
        use ra3_agent_game::UnitOrder;
        let unit_id = native_id(&self.unit_id)?;
        let order = match self.action {
            Action::Move(Movement::Step { direction }) => UnitOrder::Move(direction.world_step()),
            // Validation samples the destination height from this match's terrain.
            Action::Move(Movement::Destination { target }) => {
                UnitOrder::MoveTo([target.x, target.y, 0.0])
            }
            Action::Unload {} => return Ok(Input::Unload { unit_id }),
            Action::Attack {
                player_id,
                target_id,
                target_type,
            } => UnitOrder::Attack {
                player_id,
                target_id: native_id(&target_id)?,
                building: matches!(target_type, AttackTarget::Building),
            },
            Action::SetStance { stance } => UnitOrder::SetStance(stance.into()),
            Action::SetMode { alternate } => UnitOrder::SetMode { alternate },
            Action::UseAbility { ability_id, target } => UnitOrder::UseAbility {
                id: ability_id,
                target: match target {
                    AbilityTarget::None {} => ra3_agent_game::AbilityTarget::None,
                    AbilityTarget::Position(Position { x, y, z }) => {
                        ra3_agent_game::AbilityTarget::Position([x, y, z])
                    }
                    AbilityTarget::Unit { target_id } => {
                        ra3_agent_game::AbilityTarget::Unit(native_id(&target_id)?)
                    }
                },
            },
        };
        Ok(Input::Unit { unit_id, order })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::{Input, Reason};
    use ra3_agent_game::UnitOrder;

    fn parse(action: &str) -> Result<Order, axum::extract::rejection::JsonRejection> {
        let json = format!(
            r#"{{"matchId":"{}","unitId":"42","action":{action}}}"#,
            Uuid::nil()
        );
        axum::Json::<Order>::from_bytes(json.as_bytes()).map(|json| json.0)
    }

    #[test]
    fn movement_is_strict_and_uses_world_coordinates() {
        for (action, order) in [
            (
                r#"{"type":"move","direction":"up"}"#,
                UnitOrder::Move([0, 100]),
            ),
            (
                r#"{"type":"move","target":{"x":1200.5,"y":200}}"#,
                UnitOrder::MoveTo([1200.5, 200., 0.]),
            ),
        ] {
            assert_eq!(
                parse(action).unwrap().into_input(),
                Ok(Input::Unit { unit_id: 42, order })
            );
        }
        for action in [
            r#"{"type":"move","direction":"up","target":{"x":1,"y":2}}"#,
            r#"{"type":"move","target":{"x":1,"y":2,"z":3}}"#,
            r#"{"type":"move","target":{"x":1}}"#,
            r#"{"type":"move","target":[1,2]}"#,
            r#"{"type":"move","target":{"x":1,"y":-1}}"#,
            r#"{"type":"move","target":{"x":65536.001,"y":1}}"#,
            r#"{"type":"move","direction":{"up":null}}"#,
            r#"{"type":"move","screenMove":{"x":10,"y":20}}"#,
            r#"{"type":"unload","selection":{"x":1,"y":2}}"#,
            r#"{"type":"switch_mode"}"#,
        ] {
            assert!(parse(action).is_err(), "{action}");
        }
    }

    #[test]
    fn native_ability_targets_use_objects_and_bounded_coordinates() {
        let ability = |target: &str| {
            parse(&format!(
                r#"{{"type":"use_ability","abilityId":"deploy","target":{target}}}"#
            ))
        };
        let request = ability(r#"{"type":"position","x":65536,"y":0,"z":-65536}"#).unwrap();
        assert_eq!(
            request.into_input(),
            Ok(Input::Unit {
                unit_id: 42,
                order: UnitOrder::UseAbility {
                    id: "deploy".into(),
                    target: ra3_agent_game::AbilityTarget::Position([65536., 0., -65536.]),
                },
            })
        );
        for target in [
            r#"["none"]"#,
            r#"{"type":"position","x":1,"y":2,"z":-65537}"#,
            r#"{"type":"position","x":1,"y":2,"z":3,"angle":1}"#,
            r#"{"type":"unit","targetId":42}"#,
        ] {
            assert!(ability(target).is_err(), "{target}");
        }
    }

    #[test]
    fn native_attack_requires_typed_enemy_identity() {
        for (kind, building) in [("unit", false), ("building", true)] {
            let request = parse(&format!(
                r#"{{"type":"attack","playerId":2,"targetId":"261","targetType":"{kind}"}}"#
            ))
            .unwrap();
            assert_eq!(
                request.into_input(),
                Ok(Input::Unit {
                    unit_id: 42,
                    order: UnitOrder::Attack {
                        player_id: 2,
                        target_id: 261,
                        building
                    },
                })
            );
        }
        for invalid in [
            r#""playerId":2,"targetId":"261""#,
            r#""targetId":"261","targetType":"unit""#,
            r#""playerId":2,"targetId":261,"targetType":"unit""#,
            r#""playerId":2.5,"targetId":"261","targetType":"unit""#,
            r#""playerId":2,"targetId":"261","targetType":"position""#,
            r#""playerId":2,"targetId":"261","targetType":"unit","x":10"#,
        ] {
            assert!(parse(&format!(r#"{{"type":"attack",{invalid}}}"#)).is_err());
        }
    }

    #[test]
    fn native_ids_must_be_canonical_live_object_numbers() {
        for id in ["0", "4294967295", "4294967296", "001", "+1", "starting-0"] {
            let action = format!(
                r#"{{"type":"use_ability","abilityId":"shrink","target":{{"type":"unit","targetId":"{id}"}}}}"#
            );
            assert_eq!(
                parse(&action).unwrap().into_input(),
                Err(Reason::InvalidRequest)
            );
        }
        assert_eq!(
            parse(r#"{"type":"unload"}"#).unwrap().into_input(),
            Ok(Input::Unload { unit_id: 42 })
        );
    }
}
