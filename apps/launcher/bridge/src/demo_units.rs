use std::collections::HashMap;

use crate::{
    orders::Error,
    state::{Position, Unit},
    unit_command::{Action, Capabilities, Direction, Stance},
};

const MOVE_STEP: f64 = 100.0;

#[derive(Default)]
struct UnitState {
    position: Option<Position>,
    stance: Option<Stance>,
    switched: bool,
}

#[derive(Default)]
pub struct DemoUnits(HashMap<String, UnitState>);

impl DemoUnits {
    pub fn apply(&self, units: &mut [Unit]) {
        for unit in units {
            let Some(control) = unit.control.as_mut() else {
                continue;
            };
            let Some(state) = self.0.get(&control.instance_id) else {
                continue;
            };
            if let Some(position) = &state.position {
                unit.object.position = position.clone();
            }
            if let Some(stance) = state.stance {
                control.stance = stance;
            }
            if state.switched {
                std::mem::swap(&mut unit.weapon_mode, &mut control.alternate_mode);
            }
        }
    }

    pub fn order(&mut self, units: &mut [Unit], id: String, action: Action) -> Result<(), Error> {
        let unit = units
            .iter_mut()
            .find(|unit| {
                unit.control
                    .as_ref()
                    .is_some_and(|control| control.instance_id == id)
            })
            .ok_or(Error::UnitUnavailable)?;
        let control = unit.control.as_mut().expect("found controlled unit");
        if matches!(action, Action::SwitchMode) && control.alternate_mode.is_none() {
            return Err(Error::ModeUnavailable);
        }
        let state = self.0.entry(id).or_default();
        match action {
            Action::Move { direction } => {
                let position = &mut unit.object.position;
                match direction {
                    Direction::Up => position.y -= MOVE_STEP,
                    Direction::Down => position.y += MOVE_STEP,
                    Direction::Left => position.x -= MOVE_STEP,
                    Direction::Right => position.x += MOVE_STEP,
                }
                state.position = Some(position.clone());
            }
            Action::SetStance { stance } => {
                control.stance = stance;
                state.stance = Some(stance);
            }
            Action::SwitchMode => {
                std::mem::swap(&mut unit.weapon_mode, &mut control.alternate_mode);
                state.switched = !state.switched;
            }
        }
        Ok(())
    }
}

pub fn configure(unit: &mut Unit, id: String) {
    let modes = match unit.object.type_id.as_str() {
        "Peacekeeper" => Some(("霰弹枪", "盾牌")),
        "JavelinSoldier" => Some(("常规导弹", "激光锁定")),
        "GuardianTank" => Some(("主炮", "目标指示器")),
        _ => None,
    };
    if let Some((default, _)) = modes {
        unit.weapon_mode.get_or_insert(default);
    }
    unit.control = Some(Capabilities {
        instance_id: id,
        stance: Stance::Guard,
        alternate_mode: modes.map(|(default, alternate)| {
            if unit.weapon_mode == Some(alternate) {
                default
            } else {
                alternate
            }
        }),
    });
}
