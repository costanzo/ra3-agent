use super::Reason;
use crate::{
    api::{
        control::CameraFocus,
        hud,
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

pub(crate) fn prepare_hud(
    state: &GameState,
    match_id: Uuid,
    action: hud::Action,
) -> Result<u32, Reason> {
    state
        .with_fresh_snapshot(match_id, |sample, _| {
            let hud::Action::Evacuate { unit_id } = action else {
                // Protocol activation currently only exists in Demo.
                return Err(Reason::UnsupportedSource);
            };
            let unit_id = unit_id.parse().map_err(|_| Reason::InvalidRequest)?;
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
            production_order(
                &sample.telemetry.local.buildings,
                terrain
                    .and_then(|t| t.landmarks.as_ref())
                    .map_or(&[], |map| map.ore_nodes.as_slice()),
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
    nodes: &[OreNode],
) -> Result<Option<f32>, Reason> {
    if template != 0x8ECE261C {
        return Ok(None);
    }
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

#[cfg(test)]
mod refinery_tests {
    use super::{
        Action, Building, OreNode, ProductionOrder, QueueState, Reason, production,
        production_order, refinery_facing,
    };
    use crate::api::telemetry::{Position, ProductionItem, WorldObject};
    use std::f32::consts::FRAC_PI_4;

    const REFINERY: u32 = 0x8ECE261C;

    #[test]
    fn ready_yard_preserves_the_manual_replay_placement_fields() {
        let mut yard = Building {
            object: WorldObject {
                type_id: "0x61A093F6".into(),
                name: "建造场".into(),
                position: Position {
                    x: 3976.0574,
                    y: 2175.7715,
                    z: 210.,
                },
                health: None,
            },
            instance_id: Some("237".into()),
            local_visibility: None,
            native_control: None,
            production: Some(vec![ProductionItem {
                id: None,
                type_id: "0x8ECE261C".into(),
                name: None,
                progress: Some(1.),
                state: Some(QueueState::ReadyToPlace),
            }]),
            trainable: Some(vec![production::TrainingOption {
                type_id: "0x8ECE261C".into(),
                name: "精炼厂",
                cost: 2000,
                structure: Some(true),
                disabled_reason: None,
            }]),
        };
        let nodes = [
            OreNode {
                x: 3413.9072,
                y: 2419.7234,
                angle: -FRAC_PI_4,
            },
            OreNode {
                x: 4156.369,
                y: 1634.835,
                angle: 3.0 * FRAC_PI_4,
            },
        ];
        let place = |yard: &Building, id: &str, x, y| {
            production_order(
                std::slice::from_ref(yard),
                &nodes,
                id,
                Action::Place {
                    type_id: "0x8ECE261C".into(),
                    position: production::Position { x, y, z: 210. },
                },
            )
        };
        // Independent f32 words from the two MSG_PLACE_STRUCTURE records in
        // d0940e68 (frames 643 and 1006). These are explicit snapped sites.
        for (x, y, expected) in [
            (
                3541.1865,
                2292.444,
                [0x455d52fc, 0x450f471b, 0x43520000, 0x4016cbe4],
            ),
            (
                4029.0908,
                1762.114,
                [0x457bd174, 0x44dc43a6, 0x43520000, 0xbf490fdb],
            ),
        ] {
            let (
                id,
                ProductionOrder::Place {
                    template_hash,
                    position,
                    facing: Some(angle),
                },
            ) = place(&yard, "237", x, y).unwrap()
            else {
                panic!("missing placement or facing")
            };
            assert_eq!((id, template_hash), (237, REFINERY));
            let [x, y, z] = position;
            assert_eq!([x, y, z, angle].map(f32::to_bits), expected);
        }
        assert!(matches!(
            place(&yard, "238", 3541.1865, 2292.444),
            Err(Reason::UnitUnavailable)
        ));
        yard.production.as_mut().unwrap()[0].state = Some(QueueState::Producing);
        assert!(matches!(
            place(&yard, "237", 3541.1865, 2292.444),
            Err(Reason::CommandRejected)
        ));
    }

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
                refinery_facing(REFINERY, [x, 3798.5105, 280.], &nodes).unwrap(),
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
        let lower = refinery_facing(REFINERY, [4029.09, 1762.1143, 210.], &nodes)
            .unwrap()
            .unwrap();
        let upper = refinery_facing(REFINERY, [3541.1865, 2292.444, 210.], &nodes)
            .unwrap()
            .unwrap();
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
        assert!(matches!(refinery_facing(REFINERY, site, &[]), Ok(None)));
        assert!(matches!(
            refinery_facing(0x89B86E3D, site, &nodes),
            Ok(None)
        ));
        assert!(matches!(
            refinery_facing(REFINERY, [306., 400., 10.], &nodes),
            Ok(None)
        ));
        assert!(matches!(
            refinery_facing(REFINERY, [305., 400., 10.], &nodes),
            Ok(Some(_))
        ));
        let opposite = OreNode {
            x: 460.,
            y: 400.,
            angle: std::f32::consts::PI,
        };
        assert!(matches!(
            refinery_facing(REFINERY, site, &[node, opposite]),
            Err(Reason::CommandRejected)
        ));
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
    local_buildings: &[Building],
    ore_nodes: &[OreNode],
    building_id: &str,
    action: production::Action,
) -> Result<(u32, ProductionOrder), Reason> {
    let building = local_buildings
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
    if unit.native_control.as_ref().and_then(|c| c.direct_attack) != Some(true) {
        return Err(Reason::CommandUnavailable);
    }
    let hash = unit
        .object
        .type_id
        .strip_prefix("0x")
        .and_then(|id| u32::from_str_radix(id, 16).ok())
        .ok_or(Reason::CommandUnavailable)?;
    let range = ra3_agent_game::attack_range(hash).ok_or(Reason::CommandUnavailable)?;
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
    let dog = hash == ra3_agent_game::ATTACK_DOG;
    let target = if building {
        enemy
            .buildings
            .iter()
            .find(|b| {
                !dog && b.instance_id.as_deref() == Some(id.as_str())
                    && matches!(b.local_visibility, Some(Visibility::Visible))
            })
            .map(|b| &b.object)
    } else {
        enemy
            .units
            .iter()
            .find(|u| {
                u.target_id == Some(target_id)
                    && u.observation_id.as_deref() == Some(id.as_str())
                    && u.containment.is_none()
                    && matches!(u.local_visibility, Some(Visibility::Visible))
                    && u.target_kind.is_some()
                    && (!dog || u.target_kind == Some(TargetUnitKind::Infantry))
            })
            .map(|u| &u.object)
    }
    .filter(|object| alive(object))
    .ok_or(Reason::TargetUnavailable)?;
    let from = &unit.object.position;
    let to = &target.position;
    if (to.x - from.x).hypot(to.y - from.y) <= range {
        Ok(())
    } else {
        Err(Reason::TargetUnavailable)
    }
}
