use super::Reason;
use crate::{
    api::{
        hud,
        production::{self, Action, QueueState},
        telemetry::{Landmarks, OreNode, ProtocolState, Snapshot, TargetUnitKind, Terrain},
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
        .with_fresh_snapshot(match_id, |sample, _| {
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
        .with_fresh_snapshot(match_id, |sample, terrain| {
            production_order(
                sample,
                terrain.and_then(|t| t.landmarks.as_ref()),
                building_id,
                action,
            )
        })
        .map_err(Reason::from)?
}

// Match the SDK's predicted refinery center, not the ore node nearest the yard.
// The node faces its unloading site. The refinery should face back toward the node.
fn refinery_facing(template: u32, [x, y, _]: [f32; 3], nodes: &[OreNode]) -> Option<f32> {
    if template != 0x8ECE261C {
        return None;
    }
    let mut matches = nodes.iter().filter(|node| {
        let (sin, cos) = node.angle.sin_cos();
        (node.x + 180.0 * cos - x).hypot(node.y + 180.0 * sin - y) <= 25.0
    });
    let node = matches.next()?;
    if matches.next().is_some() {
        return None;
    }
    // Keep the dock parallel to the ore lane even when the site is slightly
    // offset. Computing a bearing from the rounded center can skew that axis.
    let angle = f64::from(node.angle);
    Some((-angle.sin()).atan2(-angle.cos()) as f32)
}

#[cfg(test)]
mod refinery_tests {
    use super::{OreNode, refinery_facing};
    use std::f32::consts::FRAC_PI_4;

    const REFINERY: u32 = 0x8ECE261C;

    #[test]
    fn snapped_manual_refinery_keeps_the_map_axis_across_site_tolerance() {
        // map_mp_4_feasel5, first placement from the manual replay.
        let nodes = [OreNode {
            x: 5811.0703,
            y: 3671.2307,
            angle: 3.0 * FRAC_PI_4,
        }];
        for x in [5683.791, 5693.791] {
            assert_eq!(
                refinery_facing(REFINERY, [x, 3798.5105, 280.], &nodes),
                Some(-FRAC_PI_4)
            );
        }
    }

    #[test]
    fn opposite_ore_sites_face_their_own_node() {
        // map_mp_2_rao1, match d134358c, the two ore sites near the same yard.
        let nodes = [
            OreNode {
                x: 4156.369,
                y: 1634.835,
                angle: 3.0 * FRAC_PI_4,
            },
            OreNode {
                x: 3413.9072,
                y: 2419.7234,
                angle: -FRAC_PI_4,
            },
        ];
        let lower = refinery_facing(REFINERY, [4029.09, 1762.1143, 210.], &nodes).unwrap();
        let upper = refinery_facing(REFINERY, [3541.1865, 2292.444, 210.], &nodes).unwrap();
        assert!((lower + FRAC_PI_4).abs() < 0.001);
        assert!((upper - 3.0 * FRAC_PI_4).abs() < 0.001);
    }

    #[test]
    fn only_an_unambiguous_paired_refinery_overrides_the_default() {
        let node = OreNode {
            x: 100.,
            y: 400.,
            angle: 0.,
        };
        let site = [280., 400., 10.];
        let nodes = [node.clone()];
        assert!(refinery_facing(REFINERY, site, &[]).is_none());
        assert!(refinery_facing(0x89B86E3D, site, &nodes).is_none());
        assert!(refinery_facing(REFINERY, [306., 400., 10.], &nodes).is_none());
        assert!(refinery_facing(REFINERY, [305., 400., 10.], &nodes).is_some());
        assert!(refinery_facing(REFINERY, site, &[node.clone(), node]).is_none());
    }
}

#[cfg(test)]
#[test]
fn movement_elevation_respects_partial_cells_and_edges() {
    let map = Terrain {
        name: "slope".into(),
        width: 150,
        height: 100,
        step: 100,
        columns: 3,
        rows: 2,
        water_height: None,
        landmarks: None,
        elevations: vec![100., 150., 200., 200., 250., 300.],
    };
    assert_eq!(elevation_at(&map, 125., 50.), Some(225.));
    assert_eq!(elevation_at(&map, 150., 100.), Some(300.));
    assert_eq!(elevation_at(&map, 151., 100.), None);
    assert_eq!(elevation_at(&map, f32::NAN, 0.), None);
}

fn production_order(
    sample: &Snapshot,
    landmarks: Option<&Landmarks>,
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
            facing: landmarks
                .and_then(|map| refinery_facing(template_hash, position, &map.ore_nodes)),
        }
    } else {
        ProductionOrder::Queue {
            template_hash,
            batch,
        }
    };
    Ok((id, order))
}

fn elevation_at(map: &Terrain, x: f32, y: f32) -> Option<f32> {
    let step = map.step as f32;
    let (width, height) = (map.width as f32, map.height as f32);
    if !(0.0..=width).contains(&x)
        || !(0.0..=height).contains(&y)
        || step == 0.0
        || map.columns < 2
        || map.rows < 2
    {
        return None;
    }
    // The last row and column can be closer than one full sample step.
    let i = ((x / step).floor() as u32).min(map.columns - 2);
    let j = ((y / step).floor() as u32).min(map.rows - 2);
    let left = i as f32 * step;
    let bottom = j as f32 * step;
    let dx = (x - left) / step.min(width - left);
    let dy = (y - bottom) / step.min(height - bottom);
    let row = |index: u32| -> Option<f32> {
        let start = index as usize * map.columns as usize + i as usize;
        Some(map.elevations.get(start)? * (1.0 - dx) + map.elevations.get(start + 1)? * dx)
    };
    let height = row(j)? * (1.0 - dy) + row(j + 1)? * dy;
    height.is_finite().then_some(height)
}

pub(crate) fn validate_unit(
    state: &GameState,
    match_id: Uuid,
    unit_id: u32,
    order: &mut ra3_agent_game::UnitOrder,
) -> Result<(), Reason> {
    state
        .with_fresh_snapshot(match_id, |sample, terrain| {
            unit_order(sample, unit_id, order)?;
            if let ra3_agent_game::UnitOrder::MoveTo([x, y, z]) = order {
                let map = terrain.ok_or(Reason::TargetUnavailable)?;
                *z = elevation_at(map, *x, *y).ok_or(Reason::InvalidPoint)?;
            }
            Ok(())
        })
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
