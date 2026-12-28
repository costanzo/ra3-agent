use std::collections::HashMap;

use super::capture::demo_navigation_grid;
use crate::{
    api::telemetry::{Position, Unit},
    api::unit_command::{Action, Capabilities, Movement, Stance},
    commands::Reason,
};

#[derive(Default)]
struct UnitState {
    position: Option<Position>,
    stance: Option<Stance>,
    alternate: Option<bool>,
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
            if let Some(alternate) = state.alternate {
                set_mode(unit, alternate);
            }
        }
    }

    pub fn order(&mut self, units: &mut [Unit], id: String, action: Action) -> Result<(), Reason> {
        let unit = units
            .iter_mut()
            .find(|unit| {
                unit.control
                    .as_ref()
                    .is_some_and(|control| control.instance_id == id)
            })
            .ok_or(Reason::UnitUnavailable)?;
        if unit.containment.is_some() {
            return Err(Reason::UnitContained);
        }
        let state = self.0.entry(id).or_default();
        match action {
            Action::Move(movement) => {
                let mut position = unit.object.position.clone();
                match movement {
                    Movement::Step { direction } => {
                        let [dx, dy] = direction.world_step().map(f64::from);
                        position.x += dx;
                        position.y += dy;
                    }
                    Movement::Destination { target } => {
                        position.x = target.x.into();
                        position.y = target.y.into();
                        if !in_bounds(&position) {
                            return Err(Reason::InvalidPoint);
                        }
                    }
                }
                if unit.object.type_id != "ApolloFighter" && !passable(&position) {
                    return Err(Reason::InvalidPoint);
                }
                unit.object.position = position.clone();
                state.position = Some(position);
            }
            Action::SetStance { stance } => {
                unit.control.as_mut().expect("found controlled unit").stance = stance;
                state.stance = Some(stance);
            }
            Action::SetMode { alternate } => {
                if !set_mode(unit, alternate) {
                    return Err(Reason::ModeUnavailable);
                }
                state.alternate = Some(alternate);
            }
            Action::Attack { .. } | Action::UseAbility { .. } | Action::Unload {} => {
                return Err(Reason::InvalidRequest);
            }
        }
        Ok(())
    }
}

fn set_mode(unit: &mut Unit, alternate: bool) -> bool {
    let Some(control) = unit
        .control
        .as_mut()
        .filter(|control| control.alternate.is_some())
    else {
        return false;
    };
    if control.alternate != Some(alternate) {
        std::mem::swap(&mut unit.weapon_mode, &mut control.alternate_mode);
        control.alternate = Some(alternate);
    }
    true
}

fn in_bounds(position: &Position) -> bool {
    let grid = demo_navigation_grid();
    (grid.origin_x..grid.origin_x + grid.rows[0].len() as f64 * 100.0).contains(&position.x)
        && (grid.origin_y..grid.origin_y + grid.rows.len() as f64 * 100.0).contains(&position.y)
}

fn passable(position: &Position) -> bool {
    let grid = demo_navigation_grid();
    let x = ((position.x - grid.origin_x) / 100.0).floor();
    let y = ((position.y - grid.origin_y) / 100.0).floor();
    x >= 0.0
        && y >= 0.0
        && grid
            .rows
            .get(y as usize)
            .and_then(|row| row.as_bytes().get(x as usize))
            == Some(&b'.')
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
    unit.observation_id = Some(id.clone());
    unit.control = Some(Capabilities {
        instance_id: id,
        stance: Stance::Guard,
        alternate: modes.map(|(_, alternate)| unit.weapon_mode == Some(alternate)),
        alternate_mode: modes.map(|(default, alternate)| {
            if unit.weapon_mode == Some(alternate) {
                default
            } else {
                alternate
            }
        }),
    });
}
