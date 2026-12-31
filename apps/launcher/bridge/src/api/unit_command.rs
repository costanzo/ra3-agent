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
    Stop {},
    Scatter {},
    Group {
        members: Vec<String>,
        #[serde(deserialize_with = "object")]
        order: GroupOrder,
    },
    Route {
        #[serde(deserialize_with = "variant")]
        mode: RouteMode,
        steps: Vec<RouteStep>,
    },
    Formation {
        members: Vec<String>,
        #[serde(deserialize_with = "destination")]
        target: MoveTarget,
        angle: f32,
        #[serde(deserialize_with = "super::orders::integer")]
        columns: u32,
    },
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

// A closed, nonrecursive set: a shared order never carries another selection.
#[derive(Clone, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum GroupOrder {
    Move {
        #[serde(deserialize_with = "destination")]
        target: MoveTarget,
        #[serde(default, deserialize_with = "group_mode")]
        mode: Option<MoveMode>,
    },
    Stop {},
    Scatter {},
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
}

fn group_mode<'de, D: Deserializer<'de>>(input: D) -> Result<Option<MoveMode>, D::Error> {
    match variant(input)? {
        MoveMode::Attack => Ok(Some(MoveMode::Attack)),
        _ => Err(serde::de::Error::custom("unsupported group move mode")),
    }
}

impl GroupOrder {
    pub fn action(self) -> Action {
        match self {
            Self::Move { target, mode } => Action::Move(match mode {
                None => Movement::Destination { target },
                Some(mode) => Movement::Tactical { target, mode },
            }),
            Self::Stop {} => Action::Stop {},
            Self::Scatter {} => Action::Scatter {},
            Self::Attack {
                player_id,
                target_id,
                target_type,
            } => Action::Attack {
                player_id,
                target_id,
                target_type,
            },
            Self::SetStance { stance } => Action::SetStance { stance },
        }
    }
}

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum RouteMode {
    Waypoints,
    Patrol,
    Plan,
}

#[derive(Clone, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum RouteStep {
    Move {
        #[serde(deserialize_with = "super::orders::nonempty_id")]
        unit_id: String,
        #[serde(deserialize_with = "destination")]
        target: MoveTarget,
        #[serde(default, deserialize_with = "optional_mode")]
        mode: Option<MoveMode>,
    },
    Attack {
        #[serde(deserialize_with = "super::orders::nonempty_id")]
        unit_id: String,
        #[serde(deserialize_with = "super::orders::integer")]
        player_id: u32,
        #[serde(deserialize_with = "super::orders::nonempty_id")]
        target_id: String,
        #[serde(deserialize_with = "variant")]
        target_type: AttackTarget,
    },
}

fn optional_mode<'de, D: Deserializer<'de>>(input: D) -> Result<Option<MoveMode>, D::Error> {
    variant(input).map(Some)
}

impl RouteStep {
    pub fn id(&self) -> &str {
        match self {
            Self::Move { unit_id, .. } | Self::Attack { unit_id, .. } => unit_id,
        }
    }
    pub fn action(self) -> Action {
        match self {
            Self::Move { target, mode, .. } => Action::Move(match mode {
                None => Movement::Destination { target },
                Some(mode) => Movement::Tactical { target, mode },
            }),
            Self::Attack {
                player_id,
                target_id,
                target_type,
                ..
            } => Action::Attack {
                player_id,
                target_id,
                target_type,
            },
        }
    }
}

pub(crate) fn valid_route(id: &str, mode: RouteMode, steps: &[RouteStep]) -> bool {
    (1..=31).contains(&steps.len())
        && steps[0].id() == id
        && steps.iter().all(|step| {
            (mode == RouteMode::Plan || step.id() == id)
                && (mode != RouteMode::Patrol || matches!(step, RouteStep::Move { .. }))
        })
}

// Only a string is a valid enum value. Serde also accepts {"guard":null} by default.
fn variant<'de, D: Deserializer<'de>, T: Deserialize<'de>>(input: D) -> Result<T, D::Error> {
    T::deserialize(String::deserialize(input)?.into_deserializer())
}

#[derive(Clone, Deserialize)]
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
    Tactical {
        #[serde(deserialize_with = "destination")]
        target: MoveTarget,
        #[serde(deserialize_with = "variant")]
        mode: MoveMode,
    },
    Destination {
        #[serde(deserialize_with = "destination")]
        target: MoveTarget,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum MoveMode {
    Attack,
    Assault,
    Force,
    Reverse,
}

pub(super) fn destination<'de, D: Deserializer<'de>>(input: D) -> Result<MoveTarget, D::Error> {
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

#[derive(Clone, Copy, Deserialize, PartialEq, Serialize)]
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

#[derive(Clone, PartialEq, Serialize)]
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

#[derive(Clone, PartialEq, Serialize)]
pub struct NativeAbility {
    pub id: &'static str,
    pub label: &'static str,
    pub target: AbilityTargetKind,
}

#[derive(Clone, Copy, PartialEq, Serialize)]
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

#[derive(Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeMode {
    pub alternate: bool,
    pub next_label: &'static str,
}

#[derive(Clone, PartialEq, Serialize)]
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

pub(crate) fn valid_members(leader: &str, members: &[String]) -> bool {
    (1..=31).contains(&members.len())
        && members
            .iter()
            .enumerate()
            .all(|(i, id)| !id.is_empty() && id != leader && !members[..i].contains(id))
}

pub(crate) fn valid_formation(leader: &str, members: &[String], angle: f32, columns: u32) -> bool {
    valid_members(leader, members)
        && (1..=members.len() + 1).contains(&(columns as usize))
        && angle.is_finite()
        && angle.abs() <= std::f32::consts::PI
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
            Action::Move(Movement::Tactical { target, mode }) => UnitOrder::TacticalMove {
                position: [target.x, target.y, 0.],
                mode: match mode {
                    MoveMode::Attack => ra3_agent_game::MoveMode::Attack,
                    MoveMode::Assault => ra3_agent_game::MoveMode::Assault,
                    MoveMode::Force => ra3_agent_game::MoveMode::Force,
                    MoveMode::Reverse => ra3_agent_game::MoveMode::Reverse,
                },
            },
            Action::Route { mode, steps } => {
                use crate::commands::Reason;
                if !valid_route(&self.unit_id, mode, &steps) {
                    return Err(Reason::InvalidRequest);
                }
                let mut items = Vec::with_capacity(steps.len());
                for step in steps {
                    let order = Order {
                        match_id: self.match_id,
                        unit_id: step.id().to_owned(),
                        action: step.action(),
                    };
                    let Input::Unit { unit_id, order } = order.into_input()? else {
                        return Err(Reason::InvalidRequest);
                    };
                    items.push((unit_id, order));
                }
                UnitOrder::Route {
                    mode: match mode {
                        RouteMode::Waypoints => ra3_agent_game::RouteMode::Waypoints,
                        RouteMode::Plan => ra3_agent_game::RouteMode::Plan,
                        RouteMode::Patrol => ra3_agent_game::RouteMode::Patrol,
                    },
                    steps: items,
                }
            }
            Action::Stop {} => UnitOrder::Stop,
            Action::Scatter {} => UnitOrder::Scatter,
            Action::Group { members, order } => {
                use crate::commands::Reason;
                if !valid_members(&self.unit_id, &members) {
                    return Err(Reason::InvalidRequest);
                }
                let nested = Order {
                    action: order.action(),
                    ..self
                };
                let Input::Unit { order, .. } = nested.into_input()? else {
                    return Err(Reason::InvalidRequest);
                };
                UnitOrder::Group {
                    members: members
                        .iter()
                        .map(|id| native_id(id))
                        .collect::<Result<_, _>>()?,
                    order: Box::new(order),
                }
            }
            Action::Formation {
                members,
                target,
                angle,
                columns,
            } => {
                if !valid_formation(&self.unit_id, &members, angle, columns) {
                    return Err(crate::commands::Reason::InvalidRequest);
                }
                UnitOrder::Formation {
                    members: members
                        .iter()
                        .map(|id| native_id(id))
                        .collect::<Result<_, _>>()?,
                    position: [target.x, target.y, 0.],
                    angle,
                    columns,
                }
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
    fn tactical_actions_only_accept_bounded_typed_orders() {
        for invalid in [
            r#"{"type":"stop","target":{"x":1,"y":2}}"#,
            r#"{"type":"move","mode":"force","direction":"up"}"#,
            r#"{"type":"move","mode":"unknown","target":{"x":1,"y":2}}"#,
            r#"{"type":"route","mode":"plan","steps":[{"type":"move","unitId":"42","mode":null,"target":{"x":1,"y":2}}]}"#,
            r#"{"type":"route","mode":"plan","steps":[{"type":"stop","unitId":"42"}]}"#,
        ] {
            assert!(parse(invalid).is_err(), "{invalid}");
        }
        let first = r#"{"type":"move","unitId":"42","mode":"assault","target":{"x":1,"y":2}}"#;
        let second =
            r#"{"type":"attack","unitId":"43","playerId":3,"targetType":"unit","targetId":"55"}"#;
        let route = |mode: &str, steps: &str| {
            parse(&format!(
                r#"{{"type":"route","mode":"{mode}","steps":[{steps}]}}"#
            ))
            .unwrap()
            .into_input()
        };
        let mixed = format!("{first},{second}");
        let Ok(Input::Unit {
            unit_id: 42,
            order: UnitOrder::Route { steps, .. },
        }) = route("plan", &mixed)
        else {
            panic!()
        };
        assert!(matches!(
            &steps[..],
            [
                (
                    42,
                    UnitOrder::TacticalMove {
                        mode: ra3_agent_game::MoveMode::Assault,
                        ..
                    }
                ),
                (43, UnitOrder::Attack { target_id: 55, .. })
            ]
        ));
        assert!(route("waypoints", &mixed).is_err());
        assert!(route("waypoints", &mixed.replace("43", "42")).is_ok());
        assert!(route("patrol", &mixed.replace("43", "42")).is_err());
        assert!(route("plan", second).is_err());
        assert!(route("plan", "").is_err());
        assert!(route("plan", &[first; 32].join(",")).is_err());
        assert!(route("patrol", &[first; 31].join(",")).is_ok());
        assert!(!valid_formation("42", &["42".into()], 0., 2));
        assert!(!valid_formation("42", &["43".into(), "43".into()], 0., 2));
        assert!(!valid_formation("42", &["43".into()], 0., 3));
    }

    #[test]
    fn group_accepts_only_distinct_members_and_one_shared_order() {
        let group = |members: &str, order: &str| {
            parse(&format!(
                r#"{{"type":"group","members":[{members}],"order":{order}}}"#
            ))
        };
        let stop = r#"{"type":"stop"}"#;
        for order in [
            stop,
            r#"{"type":"scatter"}"#,
            r#"{"type":"move","target":{"x":100,"y":250}}"#,
            r#"{"type":"move","mode":"attack","target":{"x":100,"y":250}}"#,
            r#"{"type":"attack","targetType":"building","playerId":5,"targetId":"81"}"#,
            r#"{"type":"set_stance","stance":"hold_ground"}"#,
        ] {
            let Ok(Input::Unit { order: single, .. }) = parse(order).unwrap().into_input() else {
                panic!()
            };
            assert_eq!(
                group(r#""43","44""#, order).unwrap().into_input(),
                Ok(Input::Unit {
                    unit_id: 42,
                    order: UnitOrder::Group {
                        members: vec![43, 44],
                        order: Box::new(single)
                    },
                })
            );
        }
        for invalid in [
            r#"{"type":"group","members":["44"],"order":{"type":"stop"}}"#,
            r#"{"type":"route","mode":"plan","steps":[]}"#,
            r#"{"type":"move","direction":"up"}"#,
            r#"{"type":"move","mode":"assault","target":{"x":1,"y":2}}"#,
            r#"{"type":"move","mode":null,"target":{"x":1,"y":2}}"#,
            r#"{"type":"attack","playerId":5,"targetId":"81"}"#,
            r#"{"type":"set_mode","alternate":false}"#,
            r#"{"type":"set_stance","stance":"guard","unitId":"43"}"#,
            r#"{"type":"stop","members":["44"]}"#,
            r#"["stop"]"#,
        ] {
            assert!(group(r#""43""#, invalid).is_err(), "{invalid}");
        }
        for invalid in [
            "",
            r#""""#,
            r#""42""#,
            r#""43","43""#,
            r#""043""#,
            r#""0""#,
            r#""4294967295""#,
        ] {
            assert_eq!(
                group(invalid, stop).unwrap().into_input(),
                Err(Reason::InvalidRequest)
            );
        }
        let ids = (1..=31)
            .map(|n| format!(r#""{n}""#))
            .collect::<Vec<_>>()
            .join(",");
        assert!(group(&ids, stop).unwrap().into_input().is_ok());
        assert_eq!(
            group(&format!(r#"{ids},"32""#), stop).unwrap().into_input(),
            Err(Reason::InvalidRequest)
        );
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
