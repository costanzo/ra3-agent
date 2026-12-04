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
    pub fn input(self) -> (Uuid, crate::control::Input) {
        use ra3_agent_game::UnitOrder;
        let order = match self.action {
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
            crate::control::Input::Unit {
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
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Action {
    Move { direction: Direction },
    SetStance { stance: Stance },
    SwitchMode,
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

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeMode {
    pub alternate: bool,
    pub next_label: &'static str,
}

#[cfg(windows)]
impl From<ra3_agent_game::NativeCapabilities> for NativeCapabilities {
    fn from(control: ra3_agent_game::NativeCapabilities) -> Self {
        use ra3_agent_game::Stance as GameStance;
        Self {
            stance: control.stance.map(|stance| match stance {
                GameStance::Aggressive => Stance::Aggressive,
                GameStance::Guard => Stance::Guard,
                GameStance::HoldGround => Stance::HoldGround,
                GameStance::HoldFire => Stance::HoldFire,
            }),
            mode: control.mode.map(|mode| NativeMode {
                alternate: mode.alternate,
                next_label: mode.next_label,
            }),
            abilities: control
                .abilities
                .iter()
                .map(|ability| NativeAbility {
                    id: ability.id,
                    label: ability.label,
                    target: match ability.target {
                        ra3_agent_game::TargetKind::None => AbilityTargetKind::None,
                        ra3_agent_game::TargetKind::Position => AbilityTargetKind::Position,
                        ra3_agent_game::TargetKind::EnemyVehicle => AbilityTargetKind::EnemyVehicle,
                        ra3_agent_game::TargetKind::Infantry => AbilityTargetKind::Infantry,
                    },
                })
                .collect(),
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub instance_id: String,
    pub stance: Stance,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alternate_mode: Option<&'static str>,
}
