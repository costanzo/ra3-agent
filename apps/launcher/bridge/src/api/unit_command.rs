use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NativeOrder {
    pub match_id: Uuid,
    pub unit_id: u32,
    pub action: NativeAction,
}

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum NativeAction {
    Attack {
        player_id: u32,
        target_id: u32,
        target_type: AttackTarget,
    },
    SetStance {
        stance: Stance,
    },
    SetMode {
        alternate: bool,
    },
    UseAbility {
        ability_id: String,
        target: AbilityTarget,
    },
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
    None,
    Position { x: f32, y: f32, z: f32 },
    Unit { target_id: u32 },
}

impl NativeOrder {
    pub fn input(self) -> (Uuid, crate::commands::Input) {
        use ra3_agent_game::UnitOrder;
        let order = match self.action {
            NativeAction::Attack {
                player_id,
                target_id,
                target_type,
            } => UnitOrder::Attack {
                player_id,
                target_id,
                building: matches!(target_type, AttackTarget::Building),
            },
            NativeAction::SetStance { stance } => UnitOrder::SetStance(stance.into()),
            NativeAction::SetMode { alternate } => UnitOrder::SetMode { alternate },
            NativeAction::UseAbility { ability_id, target } => UnitOrder::UseAbility {
                id: ability_id,
                target: match target {
                    AbilityTarget::None => ra3_agent_game::AbilityTarget::None,
                    AbilityTarget::Position { x, y, z } => {
                        ra3_agent_game::AbilityTarget::Position([x, y, z])
                    }
                    AbilityTarget::Unit { target_id } => {
                        ra3_agent_game::AbilityTarget::Unit(target_id)
                    }
                },
            },
        };
        (
            self.match_id,
            crate::commands::Input::Unit {
                unit_id: self.unit_id,
                order,
            },
        )
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Order {
    pub match_id: Uuid,
    pub unit_id: String,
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
    Attack { player_id: u32, target_id: String },
    SetStance { stance: Stance },
    SwitchMode,
}

#[derive(Debug, Deserialize, PartialEq)]
#[serde(untagged, deny_unknown_fields)]
pub enum Movement {
    Step { direction: Direction },
    Destination { target: MoveTarget },
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct MoveTarget {
    pub x: f32,
    pub y: f32,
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
    pub alternate_mode: Option<&'static str>,
}

#[cfg(test)]
#[test]
fn native_attack_requires_typed_enemy_identity() {
    use crate::commands::Input;
    use ra3_agent_game::UnitOrder;
    let parse = |target: &str| {
        let json = format!(
            r#"{{"matchId":"00000000-0000-0000-0000-000000000000","unitId":42,"action":{{"type":"attack",{target}}}}}"#
        );
        axum::Json::<NativeOrder>::from_bytes(json.as_bytes())
    };
    for (kind, building) in [("unit", false), ("building", true)] {
        let request = parse(&format!(
            r#""playerId":2,"targetId":261,"targetType":"{kind}""#
        ))
        .unwrap()
        .0;
        assert_eq!(
            request.input().1,
            Input::Unit {
                unit_id: 42,
                order: UnitOrder::Attack {
                    player_id: 2,
                    target_id: 261,
                    building
                },
            }
        );
    }
    for invalid in [
        r#""playerId":2,"targetId":261"#,
        r#""targetId":261,"targetType":"unit""#,
        r#""playerId":2,"targetId":"261","targetType":"unit""#,
        r#""playerId":2,"targetId":261,"targetType":"position""#,
        r#""playerId":2,"targetId":261,"targetType":"unit","x":10"#,
    ] {
        assert!(parse(invalid).is_err());
    }
}
