use super::Reason;
use crate::{
    api::{
        control::CameraFocus,
        production::{self, Action, QueueState},
        telemetry::{
            Building, OreNode, Snapshot, TargetUnitKind, Terrain, Unit, Visibility, WorldObject,
        },
    },
    state::GameState,
};
use ra3_agent_game::ProductionOrder;
use uuid::Uuid;

pub(crate) fn validate_camera(state: &GameState, focus: CameraFocus) -> Result<(), Reason> {
    state
        .with_fresh_snapshot(focus.match_id, |_, terrain| {
            let map = terrain.ok_or(Reason::SnapshotUnavailable)?;
            let point = focus.target;
            if !(0.0..=map.width as f32).contains(&point.x)
                || !(0.0..=map.height as f32).contains(&point.y)
            {
                return Err(Reason::InvalidPoint);
            }
            Ok(())
        })
        .map_err(Reason::from)?
}

pub(crate) fn validate_protocol(state: &GameState, match_id: Uuid, id: u32) -> Result<(), Reason> {
    state
        .with_fresh_snapshot(match_id, |sample, _| {
            let p = &sample.telemetry.local.player;
            if !matches!(p.faction, Some(crate::api::telemetry::Faction::Allies))
                || !p.protocol_points.is_some_and(|n| n > 0)
                || !p
                    .protocols
                    .as_ref()
                    .is_some_and(|items| items.iter().all(|item| item.id != id))
                || !p
                    .selectable_protocols
                    .as_ref()
                    .is_some_and(|items| items.contains(&id))
            {
                return Err(Reason::ProtocolUnavailable);
            }
            Ok(())
        })
        .map_err(Reason::from)?
}

pub(crate) fn unload_container(
    state: &GameState,
    match_id: Uuid,
    unit_id: u32,
) -> Result<u32, Reason> {
    state
        .with_fresh_snapshot(match_id, |sample, _| {
            sample
                .telemetry
                .local
                .units
                .iter()
                .find(|unit| unit.native_id == Some(unit_id))
                .filter(|unit| unit.containment.is_some())
                .ok_or(Reason::NotContained)?
                .unload_container_id
                .ok_or(Reason::CommandUnavailable)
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
        .with_fresh_snapshot(match_id, |sample, terrain| {
            if let Action::Rally { target } = action {
                let site = sample
                    .telemetry
                    .local
                    .buildings
                    .iter()
                    .find(|site| site.instance_id.as_deref() == Some(building_id))
                    .ok_or(Reason::BuildingUnavailable)?;
                if !alive(&site.object)
                    || !site
                        .trainable
                        .iter()
                        .flatten()
                        .any(|o| o.structure != Some(true))
                {
                    return Err(Reason::CommandRejected);
                }
                let id = building_id
                    .parse::<u32>()
                    .map_err(|_| Reason::BuildingUnavailable)?;
                if matches!(id, 0 | u32::MAX) || id.to_string() != building_id {
                    return Err(Reason::InvalidRequest);
                }
                let z = terrain
                    .ok_or(Reason::SnapshotUnavailable)?
                    .elevation_at(target.x, target.y)
                    .ok_or(Reason::InvalidPoint)?;
                return Ok((id, ProductionOrder::Rally([target.x, target.y, z])));
            }
            if matches!(action, Action::UpgradeClearance {}) {
                let player = &sample.telemetry.local.player;
                if !matches!(player.faction, Some(crate::api::telemetry::Faction::Allies))
                    || !player.credits.is_some_and(|credits| credits >= 1500)
                {
                    return Err(Reason::CommandRejected);
                }
            }
            production_order(
                &sample.telemetry.local.buildings,
                terrain.map(|t| {
                    t.landmarks
                        .as_ref()
                        .map(|map| map.ore_nodes.as_slice())
                        .unwrap_or_default()
                }),
                building_id,
                action,
            )
        })
        .map_err(Reason::from)?
}

// Match the SDK's predicted refinery center, not the ore node nearest the yard.
// The node faces its unloading site. The refinery should face back toward the node.
fn refinery_facing(
    template: u32,
    [x, y, _]: [f32; 3],
    nodes: Option<&[OreNode]>,
) -> Result<Option<f32>, Reason> {
    if template != ra3_agent_game::ALLIED_REFINERY {
        return Ok(None);
    }
    // A fresh sample may precede its terrain. Falling back to the yard's
    // facing before we know the ore nodes can misalign the dock.
    let nodes = nodes.ok_or(Reason::SnapshotUnavailable)?;
    let mut matches = nodes.iter().filter(|node| {
        let (sin, cos) = node.angle.sin_cos();
        (node.x + 180.0 * cos - x).hypot(node.y + 180.0 * sin - y) <= 25.0
    });
    let Some(node) = matches.next() else {
        // Explicit off-site placements retain the producer facing.
        return Ok(None);
    };
    if matches.next().is_some() {
        // A conflicting pair must not silently inherit the yard's angle.
        return Err(Reason::CommandRejected);
    }
    // Keep the dock parallel to the ore lane even when the site is slightly
    // offset. Computing a bearing from the rounded center can skew that axis.
    let angle = f64::from(node.angle);
    Ok(Some((-angle.sin()).atan2(-angle.cos()) as f32))
}

fn production_order(
    local_buildings: &[Building],
    ore_nodes: Option<&[OreNode]>,
    building_id: &str,
    action: production::Action,
) -> Result<(u32, ProductionOrder), Reason> {
    let building = local_buildings
        .iter()
        .find(|building| building.instance_id.as_deref() == Some(building_id))
        .ok_or(Reason::UnitUnavailable)?;
    let id = building_id.parse().map_err(|_| Reason::UnitUnavailable)?;
    match action {
        Action::UpgradeClearance {} => {
            if !matches!(
                building.object.type_id.as_str(),
                "0x61A093F6" | "0x3C2F364B" | "0xECFE8555"
            ) || !alive(&building.object)
                || !building.production.as_ref().is_some_and(Vec::is_empty)
                || building.native_control.as_ref().and_then(|c| c.clearance) != Some("available")
            {
                return Err(Reason::TechLocked);
            }
            return Ok((id, ProductionOrder::UpgradeClearance));
        }
        Action::Sell {} => {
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
    let batch = matches!(
        action,
        Action::Train {
            count: production::TrainCount::Five,
            ..
        }
    );
    let (type_id, structure, position) = match action {
        Action::Train { type_id, .. } => (type_id, false, None),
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
            facing: refinery_facing(template_hash, position, ore_nodes)?,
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
    order: &mut ra3_agent_game::UnitOrder,
) -> Result<(), Reason> {
    state
        .with_fresh_snapshot(match_id, |sample, terrain| {
            if let ra3_agent_game::UnitOrder::Route { steps, .. } = order {
                for (id, step) in steps {
                    prepare_step(sample, *id, step, terrain)?;
                }
            } else {
                prepare_step(sample, unit_id, order, terrain)?;
            }
            Ok(())
        })
        .map_err(Reason::from)?
}

fn prepare_step(
    sample: &Snapshot,
    unit_id: u32,
    order: &mut ra3_agent_game::UnitOrder,
    terrain: Option<&Terrain>,
) -> Result<(), Reason> {
    use ra3_agent_game::UnitOrder;
    unit_order(sample, unit_id, order, terrain)?;
    if let UnitOrder::Group { members, .. } = &*order {
        for id in members {
            unit_order(sample, *id, order, terrain)?;
        }
    }
    // Resolve the one shared destination using the same sample as all actor checks.
    let order = match order {
        UnitOrder::Group { order, .. } => order.as_mut(),
        order => order,
    };
    if let UnitOrder::Formation { members, .. } = order {
        for id in members {
            unit_order(sample, *id, &UnitOrder::Stop, terrain)?;
        }
    }
    if let UnitOrder::MoveTo([x, y, z])
    | UnitOrder::TacticalMove {
        position: [x, y, z],
        ..
    }
    | UnitOrder::Formation {
        position: [x, y, z],
        ..
    } = order
    {
        let map = terrain.ok_or(Reason::SnapshotUnavailable)?;
        *z = map.elevation_at(*x, *y).ok_or(Reason::InvalidPoint)?;
    }
    if let UnitOrder::UseAbility {
        id,
        target: ra3_agent_game::AbilityTarget::Position([x, y, z]),
    } = order
        && id == "ramming_speed"
    {
        let map = terrain.ok_or(Reason::SnapshotUnavailable)?;
        let water = map
            .water_height
            .filter(|v| v.is_finite() && v.abs() <= 65_536.)
            .ok_or(Reason::SnapshotUnavailable)?;
        if ![*x, *y, *z]
            .iter()
            .all(|v| v.is_finite() && v.abs() <= 65_536.)
            || map.elevation_at(*x, *y).is_none_or(|height| height > water)
        {
            return Err(Reason::InvalidPoint);
        }
        *z = water;
    }
    Ok(())
}

fn unit_order(
    sample: &Snapshot,
    unit_id: u32,
    order: &ra3_agent_game::UnitOrder,
    terrain: Option<&Terrain>,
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
    use ra3_agent_game::{MoveMode, UnitOrder};
    if matches!(
        order,
        UnitOrder::Group { .. }
            | UnitOrder::Formation { .. }
            | UnitOrder::Stop
            | UnitOrder::Scatter
            | UnitOrder::TacticalMove { .. }
    ) && !alive(&unit.object)
    {
        return Err(Reason::UnitUnavailable);
    }
    let order = if let UnitOrder::Group { order, .. } = order {
        if matches!(**order, UnitOrder::SetStance(_))
            && unit
                .native_control
                .as_ref()
                .and_then(|c| c.stance)
                .is_none()
        {
            return Err(Reason::CommandUnavailable);
        }
        order.as_ref()
    } else {
        order
    };
    if matches!(
        order,
        UnitOrder::TacticalMove {
            mode: MoveMode::Reverse,
            ..
        }
    ) && matches!(
        unit.target_kind,
        Some(TargetUnitKind::Infantry | TargetUnitKind::Aircraft)
    ) {
        return Err(Reason::CommandRejected);
    }
    if let ra3_agent_game::UnitOrder::Attack {
        player_id,
        target_id,
        building,
    } = *order
    {
        return validate_attack(sample, unit, player_id, target_id, building);
    }
    if let ra3_agent_game::UnitOrder::UseAbility { id, target } = order {
        use crate::api::unit_command::AbilityTargetKind;
        use ra3_agent_game::AbilityTarget;
        let ability = unit
            .native_control
            .as_ref()
            .and_then(|control| control.abilities.iter().find(|ability| ability.id == id))
            .ok_or(Reason::CommandRejected)?;
        if matches!(unit_id, 0 | u32::MAX) || !alive(&unit.object) {
            return Err(Reason::UnitUnavailable);
        }
        if !matches!(
            (&ability.target, target),
            (AbilityTargetKind::None, AbilityTarget::None)
                | (AbilityTargetKind::Position, AbilityTarget::Position(_))
                | (
                    AbilityTargetKind::EnemyVehicle | AbilityTargetKind::Infantry,
                    AbilityTarget::Unit(_)
                )
        ) {
            return Err(Reason::TargetUnavailable);
        }
        if id == "tesla_nova" && !unit.pose.is_some_and(|pose| pose.over_water) {
            return Err(Reason::CommandRejected);
        }
        if id == "deploy" {
            if unit.weapon_mode == Some("部署中")
                || !matches!(ability.target, AbilityTargetKind::Position)
            {
                return Err(Reason::CommandRejected);
            }
            let ra3_agent_game::AbilityTarget::Position([x, y, z]) = *target else {
                return Err(Reason::TargetUnavailable);
            };
            // Preserve the supplied height for amphibious units on water.
            if ![x, y, z]
                .iter()
                .all(|v| v.is_finite() && v.abs() <= 65_536.)
                || x < 0.
                || y < 0.
                || terrain.is_some_and(|map| x > map.width as f32 || y > map.height as f32)
            {
                return Err(Reason::InvalidPoint);
            }
        }
        if let ra3_agent_game::AbilityTarget::Unit(target_id) = *target {
            if matches!(target_id, 0 | u32::MAX) || target_id == unit_id {
                return Err(Reason::TargetUnavailable);
            }
            let enemy_units = sample
                .telemetry
                .enemies
                .iter()
                .flatten()
                .flat_map(|player| &player.units)
                .filter(|unit| matches!(unit.local_visibility, Some(Visibility::Visible)));
            let target_id = Some(target_id);
            let valid = match ability.target {
                AbilityTargetKind::EnemyVehicle => enemy_units.into_iter().any(|enemy| {
                    enemy.target_id == target_id
                        && enemy.target_kind == Some(TargetUnitKind::Vehicle)
                        && (id != "kamikaze" || valid_kamikaze_target(enemy))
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

fn valid_kamikaze_target(unit: &Unit) -> bool {
    let Some(pose) = unit.pose else {
        return false;
    };
    let Some(hash) = unit
        .object
        .type_id
        .strip_prefix("0x")
        .and_then(|id| u32::from_str_radix(id, 16).ok())
    else {
        return false;
    };
    unit.containment.is_none()
        && alive(&unit.object)
        && unit
            .target_id
            .is_some_and(|id| unit.observation_id.as_deref() == Some(id.to_string().as_str()))
        && ra3_agent_game::can_target_kamikaze(hash, pose.over_water, pose.airborne, pose.submerged)
}

fn alive(object: &WorldObject) -> bool {
    object
        .health
        .as_ref()
        .is_some_and(|h| h.current.is_finite() && h.current > 0.)
}

fn validate_attack(
    sample: &Snapshot,
    unit: &Unit,
    player_id: u32,
    target_id: u32,
    building: bool,
) -> Result<(), Reason> {
    if matches!(unit.native_id, None | Some(0 | u32::MAX)) || !alive(&unit.object) {
        return Err(Reason::UnitUnavailable);
    }
    let control = unit
        .native_control
        .as_ref()
        .filter(|c| c.direct_attack == Some(true) && unit.object.no_attack != Some(true))
        .ok_or(Reason::CommandUnavailable)?;
    let hash = unit
        .object
        .type_id
        .strip_prefix("0x")
        .and_then(|id| u32::from_str_radix(id, 16).ok())
        .ok_or(Reason::CommandUnavailable)?;
    ra3_agent_game::attack_range(hash).ok_or(Reason::CommandUnavailable)?;
    if hash == 0xBB06_395A && unit.weapon_mode != Some("导弹") {
        return Err(Reason::CommandUnavailable);
    }
    if matches!(target_id, 0 | u32::MAX) || unit.native_id == Some(target_id) {
        return Err(Reason::TargetUnavailable);
    }
    let enemy = sample
        .telemetry
        .enemies
        .iter()
        .flatten()
        .find(|enemy| enemy.player_id == player_id)
        .ok_or(Reason::TargetUnavailable)?;
    let id = target_id.to_string();
    let (target, kind, airborne) = if building {
        enemy
            .buildings
            .iter()
            .find(|b| {
                b.instance_id.as_deref() == Some(id.as_str())
                    && matches!(b.local_visibility, Some(Visibility::Visible))
            })
            .map(|b| (&b.object, None, false))
    } else {
        enemy
            .units
            .iter()
            .find(|u| {
                u.target_id == Some(target_id)
                    && u.observation_id.as_deref() == Some(id.as_str())
                    && u.containment.is_none()
                    && matches!(u.local_visibility, Some(Visibility::Visible))
            })
            .and_then(|u| {
                Some((
                    &u.object,
                    Some(u.target_kind?.into()),
                    u.pose.and_then(|pose| pose.airborne).unwrap_or_else(|| {
                        // Previous snapshots only indicated air targets through form and type.
                        matches!(u.object.type_id.as_str(), "0x12E7D7A4" | "0xD81C1012")
                            || matches!(u.weapon_mode, Some("战机形态" | "直升机形态" | "天翼形态"))
                    }),
                ))
            })
    }
    .filter(|(object, ..)| alive(object))
    .ok_or(Reason::TargetUnavailable)?;
    // A weapon can be observed even if the power to toggle it is unavailable.
    let alternate = control
        .mode
        .as_ref()
        .map(|m| m.alternate)
        .unwrap_or_else(|| {
            unit.weapon_mode
                .is_some_and(|label| Some(label) == ra3_agent_game::alternate_weapon_label(hash))
        });
    let weapon = ra3_agent_game::WeaponState {
        alternate,
        veterancy: unit.object.veterancy,
        shrunk: unit.object.shrunk == Some(true),
    };
    let range = ra3_agent_game::attack_target_range(hash, kind, airborne, weapon)
        .ok_or(Reason::TargetUnavailable)?;
    let from = &unit.object.position;
    let to = &target.position;
    if range.contains(&(to.x - from.x).hypot(to.y - from.y)) {
        Ok(())
    } else {
        Err(Reason::TargetUnavailable)
    }
}

#[cfg(test)]
mod tests;
