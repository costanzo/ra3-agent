use serde::{Deserialize, Serialize};
use uuid::Uuid;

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

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub instance_id: String,
    pub stance: Stance,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub alternate_mode: Option<&'static str>,
}
