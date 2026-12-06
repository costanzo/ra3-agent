use super::Reason;
use crate::{
    api::{
        hud,
        production::{self, Action, QueueState},
        telemetry::{ProtocolState, Snapshot, TargetUnitKind},
    },
    state::GameState,
};
use ra3_agent_game::ProductionOrder;
use uuid::Uuid;

pub(crate) enum PreparedHud {
    Clicks(Vec<ra3_agent_game::Click>),
    Unload(u32),
}

pub(crate) fn prepare_hud(
    state: &GameState,
    match_id: Uuid,
    action: hud::Action,
) -> Result<PreparedHud, Reason> {
    state
        .with_fresh_snapshot(match_id, |sample| {
            let local = &sample.telemetry.local;
            match action {
                hud::Action::ActivateProtocol {
                    protocol_id,
                    button,
                } => {
                    if !local.player.protocols.iter().flatten().any(|protocol| {
                        protocol.id == protocol_id && protocol.state == ProtocolState::Active
                    }) {
                        return Err(Reason::ProtocolUnavailable);
                    }
                    Ok(PreparedHud::Clicks(vec![
                        button.ok_or(Reason::InvalidPoint)?.left(),
                    ]))
                }
                hud::Action::Evacuate {
                    unit_id,
                    selection,
                    button,
                } => {
                    let unit_id = unit_id.parse().map_err(|_| Reason::InvalidRequest)?;
                    let unit = local
                        .units
                        .iter()
                        .find(|unit| unit.native_id == Some(unit_id))
                        .filter(|unit| unit.containment.is_some())
                        .ok_or(Reason::NotContained)?;
                    if let Some(id) = unit.unload_container_id {
                        return Ok(PreparedHud::Unload(id));
                    }
                    Ok(PreparedHud::Clicks(vec![
                        selection.ok_or(Reason::InvalidPoint)?.left(),
                        button.ok_or(Reason::InvalidPoint)?.left(),
                    ]))
                }
            }
        })
        .map_err(Reason::from)?
}

pub(crate) fn prepare_production(
    state: &GameState,
    match_id: Uuid,
    building_id: &str,
    action: production::Action,
) -> Result<(u32, ProductionOrder), Reason> {
    state
        .with_fresh_snapshot(match_id, |sample| {
            production_order(sample, building_id, action)
        })
        .map_err(Reason::from)?
}

fn production_order(
    sample: &Snapshot,
    building_id: &str,
    action: production::Action,
) -> Result<(u32, ProductionOrder), Reason> {
    let building = sample
        .telemetry
        .local
        .buildings
        .iter()
        .find(|building| building.instance_id.as_deref() == Some(building_id))
        .ok_or(Reason::UnitUnavailable)?;
    let id = building_id.parse().map_err(|_| Reason::UnitUnavailable)?;
    match action {
        Action::Sell => {
            let control = building
                .native_control
                .as_ref()
                .ok_or(Reason::CommandRejected)?;
            return if control.can_sell {
                Ok((id, ProductionOrder::Sell))
            } else {
                Err(Reason::CommandRejected)
            };
        }
        Action::Repair { enabled } => {
            let control = building
                .native_control
                .as_ref()
                .ok_or(Reason::CommandRejected)?;
            if control.repairing.is_none() {
                return Err(Reason::CommandRejected);
            }
            return Ok((id, ProductionOrder::Repair { enabled }));
        }
        _ => {}
    }
    let batch = matches!(action, Action::TrainFive { .. });
    let (type_id, structure, position) = match action {
        Action::Train { type_id } | Action::TrainFive { type_id } => (type_id, false, None),
        Action::Build { type_id } => (type_id, true, None),
        Action::Place { type_id, position } => {
            let target = [position.x, position.y, position.z];
            if !target
                .iter()
                .all(|axis| axis.is_finite() && axis.abs() <= 65_536.0)
            {
                return Err(Reason::InvalidRequest);
            }
            (type_id, true, Some(target))
        }
        _ => return Err(Reason::UnsupportedSource),
    };
    let option = building
        .trainable
        .as_deref()
        .unwrap_or_default()
        .iter()
        .find(|option| option.type_id == type_id && option.structure.unwrap_or(false) == structure)
        .ok_or(Reason::CommandRejected)?;
    let template_hash = option
        .type_id
        .strip_prefix("0x")
        .and_then(|hash| u32::from_str_radix(hash, 16).ok())
        .ok_or(Reason::CommandUnavailable)?;
    if position.is_none() && option.disabled_reason.is_some() {
        return Err(Reason::TechLocked);
    }
    let order = if let Some(position) = position {
        let ready = building
            .production
            .as_deref()
            .unwrap_or_default()
            .iter()
            .any(|item| {
                item.type_id == type_id && matches!(item.state, Some(QueueState::ReadyToPlace))
            });
        if !ready {
            return Err(Reason::CommandRejected);
        }
        ProductionOrder::Place {
            template_hash,
            position,
        }
    } else {
        ProductionOrder::Queue {
            template_hash,
            batch,
        }
    };
    Ok((id, order))
}

pub(crate) fn validate_unit(
    state: &GameState,
    match_id: Uuid,
    unit_id: u32,
    order: &ra3_agent_game::UnitOrder,
) -> Result<(), Reason> {
    state
        .with_fresh_snapshot(match_id, |sample| unit_order(sample, unit_id, order))
        .map_err(Reason::from)?
}

fn unit_order(
    sample: &Snapshot,
    unit_id: u32,
    order: &ra3_agent_game::UnitOrder,
) -> Result<(), Reason> {
    let unit = sample
        .telemetry
        .local
        .units
        .iter()
        .find(|unit| unit.native_id == Some(unit_id))
        .ok_or(Reason::UnitUnavailable)?;
    if unit.containment.is_some() {
        return Err(Reason::UnitContained);
    }
    if let ra3_agent_game::UnitOrder::UseAbility { id, target } = order {
        use crate::api::unit_command::AbilityTargetKind;
        let ability = unit
            .native_control
            .as_ref()
            .and_then(|control| control.abilities.iter().find(|ability| ability.id == id))
            .ok_or(Reason::CommandRejected)?;
        if let ra3_agent_game::AbilityTarget::Unit(target_id) = *target {
            let enemy_units = sample
                .telemetry
                .enemies
                .iter()
                .flatten()
                .flat_map(|player| &player.units);
            let target_id = Some(target_id);
            let valid = match ability.target {
                AbilityTargetKind::EnemyVehicle => enemy_units.into_iter().any(|enemy| {
                    enemy.target_id == target_id
                        && enemy.target_kind == Some(TargetUnitKind::Vehicle)
                }),
                AbilityTargetKind::Infantry => enemy_units
                    .chain(&sample.telemetry.local.units)
                    .chain(
                        sample
                            .telemetry
                            .allies
                            .iter()
                            .flatten()
                            .flat_map(|player| &player.units),
                    )
                    .any(|unit| {
                        unit.target_id == target_id
                            && unit.target_kind == Some(TargetUnitKind::Infantry)
                    }),
                _ => false,
            };
            if !valid {
                return Err(Reason::TargetUnavailable);
            }
        }
    }
    Ok(())
}
