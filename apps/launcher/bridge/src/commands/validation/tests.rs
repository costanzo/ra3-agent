use super::*;
use crate::{
    api::{telemetry::Source, unit_command},
    demo::capture,
};

mod refinery_tests {
    use super::{
        Action, Building, OreNode, ProductionOrder, QueueState, Reason, production,
        production_order, refinery_facing,
    };
    use crate::api::telemetry::{Position, ProductionItem, WorldObject};
    use std::f32::consts::FRAC_PI_4;

    const REFINERY: u32 = 0x8ECE261C;

    #[test]
    fn clearance_is_native_only_and_cannot_upgrade_a_factory_or_repeat() {
        let mut yard = crate::demo::capture::demo_sample(5000)
            .local
            .buildings
            .remove(0);
        yard.object.type_id = "0x61A093F6".into();
        yard.object.health = Some(crate::api::telemetry::Health {
            current: 100.,
            max: 100.,
        });
        yard.instance_id = Some("237".into());
        yard.production = Some(vec![]);
        let upgrade = |b: &Building| {
            production_order(
                std::slice::from_ref(b),
                None,
                "237",
                Action::UpgradeClearance {},
            )
        };
        assert!(matches!(upgrade(&yard), Err(Reason::TechLocked)));
        yard.native_control = Some(crate::api::telemetry::BuildingControl {
            can_sell: true,
            repairing: None,
            clearance: Some("available"),
        });
        assert!(matches!(
            upgrade(&yard),
            Ok((237, ProductionOrder::UpgradeClearance))
        ));
        yard.object.type_id = "0x8209C058".into();
        assert!(matches!(upgrade(&yard), Err(Reason::TechLocked)));
        yard.object.type_id = "0x61A093F6".into();
        yard.native_control.as_mut().unwrap().clearance = Some("researching");
        assert!(matches!(upgrade(&yard), Err(Reason::TechLocked)));
        yard.native_control.as_mut().unwrap().clearance = Some("unlocked");
        assert!(matches!(upgrade(&yard), Err(Reason::TechLocked)));
    }

    #[test]
    fn ready_yard_preserves_the_manual_replay_placement_fields() {
        let mut yard = Building {
            structure_ready: None,
            weapon_mode: None,
            object: WorldObject {
                veterancy: None,
                shrunk: None,
                no_attack: None,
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
                requirements: None,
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
        let placement = |x, y| Action::Place {
            type_id: "0x8ECE261C".into(),
            position: production::Position { x, y, z: 210. },
        };
        assert!(matches!(
            production_order(
                std::slice::from_ref(&yard),
                None,
                "237",
                placement(3541.1865, 2292.444)
            ),
            Err(Reason::SnapshotUnavailable)
        ));
        let place = |yard: &Building, id: &str, x, y| {
            production_order(
                std::slice::from_ref(yard),
                Some(&nodes),
                id,
                placement(x, y),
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
                refinery_facing(REFINERY, [x, 3798.5105, 280.], Some(&nodes)).unwrap(),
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
        let lower = refinery_facing(REFINERY, [4029.09, 1762.1143, 210.], Some(&nodes))
            .unwrap()
            .unwrap();
        let upper = refinery_facing(REFINERY, [3541.1865, 2292.444, 210.], Some(&nodes))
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
        assert!(matches!(
            refinery_facing(REFINERY, site, Some(&[])),
            Ok(None)
        ));
        assert!(matches!(refinery_facing(0x89B86E3D, site, None), Ok(None)));
        assert!(matches!(
            refinery_facing(REFINERY, [306., 400., 10.], Some(&nodes)),
            Ok(None)
        ));
        assert!(matches!(
            refinery_facing(REFINERY, [305., 400., 10.], Some(&nodes)),
            Ok(Some(_))
        ));
        let opposite = OreNode {
            x: 460.,
            y: 400.,
            angle: std::f32::consts::PI,
        };
        assert!(matches!(
            refinery_facing(REFINERY, site, Some(&[node, opposite])),
            Err(Reason::CommandRejected)
        ));
    }
}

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
    assert_eq!(map.elevation_at(125., 50.), Some(225.));
    assert_eq!(map.elevation_at(150., 100.), Some(300.));
    assert_eq!(map.elevation_at(151., 100.), None);
    assert_eq!(map.elevation_at(f32::NAN, 0.), None);
}

#[test]
fn native_evacuation_requires_a_supported_container_on_the_current_passenger() {
    let state = GameState::new(Source::Native);
    state.begin_match(1, 2, None);
    let id = state.match_id().unwrap();
    let evacuate = |unit| unload_container(&state, id, unit);
    let mut sample = capture::demo_sample(5000);
    sample.local.units[0].native_id = Some(40);
    let passenger = &mut sample.local.units[1];
    passenger.native_id = Some(41);
    passenger.containment = Some("garrisoned");
    passenger.unload_container_id = Some(77);
    state.publish(1, sample);
    assert_eq!(evacuate(41).unwrap(), 77);
    assert!(matches!(evacuate(40), Err(Reason::NotContained)));
    assert!(matches!(evacuate(77), Err(Reason::NotContained)));

    let mut next = capture::demo_sample(5100);
    next.local.units[1].native_id = Some(41);
    next.local.units[1].containment = Some("garrisoned");
    state.publish(1, next);
    assert!(matches!(evacuate(41), Err(Reason::CommandUnavailable)));
}

#[test]
fn native_group_rechecks_all_actors_and_uses_one_terrain_sample() {
    use ra3_agent_game::{Stance, UnitOrder};
    let state = GameState::new(Source::Native);
    state.begin_match(1, 2, None);
    let id = state.match_id().unwrap();
    let mut sample = capture::demo_sample(5000);
    let leader = &mut sample.local.units[0];
    leader.native_id = Some(40);
    leader.object.type_id = "0x9C5D3BB8".into();
    leader.native_control = Some(unit_command::NativeCapabilities {
        direct_attack: Some(true),
        stance: Some(unit_command::Stance::Guard),
        mode: None,
        abilities: vec![],
    });
    let target = &mut sample.enemies.as_mut().unwrap()[0].units[0];
    target.target_id = Some(261);
    target.observation_id = Some("261".into());
    target.object.position = leader.object.position.clone();
    let mut second = leader.clone();
    second.native_id = Some(41);
    sample.local.units[2] = second;
    state.publish(1, sample.clone());
    let group = |order| UnitOrder::Group {
        members: vec![41],
        order: Box::new(order),
    };
    let check = |order| validate_unit(&state, id, 40, &mut group(order));
    let attack = UnitOrder::Attack {
        player_id: 5,
        target_id: 261,
        building: false,
    };
    let stance = UnitOrder::SetStance(Stance::HoldFire);
    check(attack.clone()).unwrap();
    check(stance.clone()).unwrap();
    let mut movement = group(UnitOrder::MoveTo([3350., 2850., 0.]));
    assert_eq!(
        validate_unit(&state, id, 40, &mut movement),
        Err(Reason::SnapshotUnavailable)
    );
    let snapshot = state.snapshot().ok().unwrap();
    prepare_step(&snapshot, 40, &mut movement, Some(&capture::TERRAIN)).unwrap();
    assert_eq!(movement, group(UnitOrder::MoveTo([3350., 2850., 22.1])));
    let change = |edit: fn(&mut Unit)| {
        let mut next = sample.clone();
        edit(&mut next.local.units[2]);
        state.publish(1, next);
    };
    change(|u| u.object.position.x += 2000.);
    assert_eq!(check(attack.clone()), Err(Reason::TargetUnavailable));
    change(|u| u.native_control = None);
    assert_eq!(check(attack), Err(Reason::CommandUnavailable));
    assert_eq!(check(stance), Err(Reason::CommandUnavailable));
    change(|u| u.containment = Some("garrisoned"));
    assert_eq!(check(UnitOrder::Stop), Err(Reason::UnitContained));
    change(|u| u.object.health.as_mut().unwrap().current = 0.);
    assert_eq!(
        check(UnitOrder::MoveTo([3350., 2850., 0.])),
        Err(Reason::UnitUnavailable)
    );
    change(|u| u.native_id = None);
    assert_eq!(check(UnitOrder::Scatter), Err(Reason::UnitUnavailable));
    state.invalidate_snapshot();
    assert_eq!(check(UnitOrder::Stop), Err(Reason::SnapshotUnavailable));
}

#[test]
fn native_attack_rechecks_the_current_attacker_owner_target_and_range() {
    use crate::api::telemetry::{EnemyTelemetry, Unit};
    use ra3_agent_game::UnitOrder;

    let state = GameState::new(Source::Native);
    state.begin_match(1, 2, None);
    let id = state.match_id().unwrap();
    let attack = |player_id, target_id, building| {
        validate_unit(
            &state,
            id,
            40,
            &mut UnitOrder::Attack {
                player_id,
                target_id,
                building,
            },
        )
    };
    let mut sample = capture::demo_sample(5000);
    let attacker = &mut sample.local.units[0];
    attacker.native_id = Some(40);
    attacker.native_control = Some(unit_command::NativeCapabilities {
        direct_attack: Some(true),
        stance: None,
        mode: None,
        abilities: vec![],
    });
    attacker.object.type_id = "0x9C5D3BB8".into();
    let owner = &mut sample.enemies.as_mut().unwrap()[0];
    let enemy = &mut owner.units[0];
    // Exercise the legacy type/mode fallback except where a current pose is supplied.
    enemy.pose = None;
    enemy.target_id = Some(261);
    enemy.observation_id = Some("261".into());
    enemy.object.position = attacker.object.position.clone();
    enemy.object.position.x += 195.;
    let building = &mut owner.buildings[0];
    building.instance_id = Some("262".into());
    building.object.position = enemy.object.position.clone();
    state.publish(1, sample.clone());
    attack(5, 261, false).unwrap();
    attack(5, 262, true).unwrap();
    for (player_id, target_id, building) in [
        (2, 261, false),
        (3, 262, true),
        (5, 261, true),
        (5, 262, false),
        (5, 0, false),
        (5, u32::MAX, true),
        (5, 40, false),
    ] {
        assert!(matches!(
            attack(player_id, target_id, building),
            Err(Reason::TargetUnavailable)
        ));
    }
    let change = |edit: fn(&mut Unit, &mut EnemyTelemetry)| {
        let mut next = sample.clone();
        edit(
            &mut next.local.units[0],
            &mut next.enemies.as_mut().unwrap()[0],
        );
        state.publish(1, next);
    };
    let tank = || attack(5, 261, false);
    let yard = || attack(5, 262, true);
    change(|_, e| e.units[0].local_visibility = Some(Visibility::Unknown));
    assert!(matches!(tank(), Err(Reason::TargetUnavailable)));
    change(|_, e| e.buildings[0].local_visibility = Some(Visibility::Hidden));
    assert!(matches!(yard(), Err(Reason::TargetUnavailable)));
    change(|_, e| e.units[0].containment = Some("transported"));
    assert!(matches!(tank(), Err(Reason::TargetUnavailable)));
    change(|_, e| e.units[0].target_kind = None);
    assert!(matches!(tank(), Err(Reason::TargetUnavailable)));
    change(|_, e| e.units[0].observation_id = Some("27".into()));
    assert!(matches!(tank(), Err(Reason::TargetUnavailable)));
    change(|_, e| e.buildings[0].object.health.as_mut().unwrap().current = 0.);
    assert!(matches!(yard(), Err(Reason::TargetUnavailable)));
    change(|u, _| u.object.health = None);
    assert!(matches!(tank(), Err(Reason::UnitUnavailable)));
    change(|u, _| u.native_control = None);
    assert!(matches!(tank(), Err(Reason::CommandUnavailable)));
    change(|u, _| u.object.no_attack = Some(true));
    assert!(matches!(tank(), Err(Reason::CommandUnavailable)));
    change(|u, _| u.containment = Some("garrisoned"));
    assert!(matches!(tank(), Err(Reason::UnitContained)));
    change(|u, _| u.object.type_id = "0x139CBC97".into());
    assert!(matches!(tank(), Err(Reason::TargetUnavailable)));
    // The same visible target can be in painter reach and outside cannon reach.
    change(|u, e| {
        u.object.type_id = "0x07B91527".into();
        u.weapon_mode = Some("目标指示器");
        e.units[0].object.position.x = u.object.position.x + 300.;
    });
    tank().unwrap();
    yard().unwrap();
    change(|u, e| {
        u.object.type_id = "0x07B91527".into();
        u.weapon_mode = Some("目标指示器");
        let control = u.native_control.as_mut().unwrap();
        u.object.veterancy = Some(3);
        control.mode = Some(unit_command::NativeMode {
            alternate: false,
            next_label: "目标指示器",
        });
        e.units[0].object.position.x = u.object.position.x + 187.5;
    });
    tank().unwrap();
    assert!(matches!(yard(), Err(Reason::TargetUnavailable)));
    change(|u, e| {
        u.object.type_id = "0x07B91527".into();
        let control = u.native_control.as_mut().unwrap();
        u.object.veterancy = Some(3);
        control.mode = Some(unit_command::NativeMode {
            alternate: true,
            next_label: "主炮",
        });
        e.units[0].object.position.x = u.object.position.x + 375.;
        e.buildings[0].object.position.x = u.object.position.x + 375.1;
    });
    tank().unwrap();
    assert!(matches!(yard(), Err(Reason::TargetUnavailable)));
    change(|u, e| {
        u.object.type_id = "0x07B91527".into();
        u.object.shrunk = Some(true);
        u.object.veterancy = Some(3);
        e.units[0].object.position.x = u.object.position.x + 93.75;
        e.buildings[0].object.position.x = u.object.position.x + 94.;
    });
    tank().unwrap();
    assert!(matches!(yard(), Err(Reason::TargetUnavailable)));
    change(|u, e| {
        u.weapon_mode = Some("激光锁定");
        e.units[0].object.position.x = u.object.position.x + 49.;
        e.buildings[0].object.position.x = u.object.position.x + 50.;
    });
    assert!(matches!(tank(), Err(Reason::TargetUnavailable)));
    yard().unwrap();
    change(|u, e| {
        u.object.type_id = "0xB74F8348".into();
        e.units[0].object.position.x += 4000.;
    });
    tank().unwrap();
    change(|u, e| {
        u.object.type_id = "0xB74F8348".into();
        e.units[0].target_kind = None;
    });
    assert!(matches!(tank(), Err(Reason::TargetUnavailable)));
    change(|u, _| u.object.type_id = "0x3C82B910".into());
    assert!(matches!(tank(), Err(Reason::TargetUnavailable)));
    assert!(matches!(yard(), Err(Reason::TargetUnavailable)));
    change(|u, e| {
        e.units[0].object.type_id = "0xD81C1012".into();
        e.units[0].target_kind = Some(TargetUnitKind::Infantry);
        e.units[0].object.position.x = u.object.position.x + 300.;
    });
    tank().unwrap();
    change(|u, e| {
        u.object.type_id = "0x3C82B910".into();
        e.units[0].pose = Some(crate::api::telemetry::UnitPose {
            facing: None,
            over_water: false,
            submerged: None,
            airborne: Some(true),
        });
        e.units[0].object.type_id = "0xB142DEC6".into();
        e.units[0].weapon_mode = None;
    });
    tank().unwrap();
    change(|u, e| {
        u.object.type_id = "0x3C82B910".into();
        e.units[0].object.type_id = "0xC3986ED4".into();
        e.units[0].weapon_mode = Some("战机形态");
    });
    tank().unwrap();
    change(|u, e| {
        u.object.type_id = "0x3C82B910".into();
        e.units[0].target_kind = Some(TargetUnitKind::Aircraft);
        e.units[0].object.type_id = "0xB74F8348".into();
        e.units[0].object.position.x = u.object.position.x + 16384.;
    });
    tank().unwrap();
    change(|u, e| {
        u.object.type_id = "0x3C82B910".into();
        e.units[0].target_kind = Some(TargetUnitKind::Aircraft);
        e.units[0].object.position.x = u.object.position.x + 16385.;
    });
    assert!(matches!(tank(), Err(Reason::TargetUnavailable)));
    change(|_, e| e.units[0].target_kind = Some(TargetUnitKind::Aircraft));
    assert!(matches!(tank(), Err(Reason::TargetUnavailable)));
    change(|u, e| {
        u.object.type_id = "0x07B91527".into();
        u.object.position.x += 45.;
        e.units[0].weapon_mode = Some("战机形态");
    });
    assert!(matches!(tank(), Err(Reason::TargetUnavailable)));
    yard().unwrap();
    change(|u, e| {
        u.object.type_id = "0xBB06395A".into();
        u.weapon_mode = Some("导弹");
        e.units[0].weapon_mode = Some("战机形态");
    });
    tank().unwrap();
    assert!(matches!(yard(), Err(Reason::TargetUnavailable)));
    change(|u, e| {
        u.object.type_id = "0xBB06395A".into();
        u.weapon_mode = Some("维修");
        e.units[0].weapon_mode = Some("战机形态");
    });
    assert!(matches!(tank(), Err(Reason::CommandUnavailable)));
    change(|u, _| {
        u.object.type_id = "0x4068B3D7".into();
        u.object.position.x += 45.;
    });
    tank().unwrap();
    let mut dog = sample;
    dog.local.units[0].object.type_id = "0xDDFC28DE".into();
    dog.local.units[0].object.position.x += 105.;
    state.publish(1, dog.clone());
    assert!(matches!(tank(), Err(Reason::TargetUnavailable)));
    assert!(matches!(yard(), Err(Reason::TargetUnavailable)));
    dog.enemies.as_mut().unwrap()[0].units[0].target_kind = Some(TargetUnitKind::Infantry);
    state.publish(1, dog);
    attack(5, 261, false).unwrap();
    state.invalidate_snapshot();
    assert!(matches!(
        attack(5, 261, false),
        Err(Reason::SnapshotUnavailable)
    ));
    state.begin_match(2, 2, None);
    assert!(matches!(attack(5, 261, false), Err(Reason::MatchChanged)));
}

#[test]
fn native_ability_requires_the_selected_unit_to_still_offer_it() {
    use ra3_agent_game::{AbilityTarget, UnitOrder};
    use unit_command::{AbilityTargetKind, NativeAbility, NativeCapabilities};

    let state = GameState::new(Source::Native);
    state.begin_match(1, 2, None);
    let id = state.match_id().unwrap();
    let mut sample = capture::demo_sample(5000);
    sample.local.units[0].native_id = Some(40);
    sample.local.units[0].native_control = Some(NativeCapabilities {
        direct_attack: None,
        stance: None,
        mode: None,
        abilities: vec![NativeAbility {
            id: "test-ability",
            label: "测试技能",
            target: AbilityTargetKind::None,
        }],
    });
    sample.local.units[1].native_id = Some(41);
    sample.local.units[1].containment = None;
    state.publish(1, sample);
    let mut action = UnitOrder::UseAbility {
        id: "test-ability".into(),
        target: AbilityTarget::None,
    };
    validate_unit(&state, id, 40, &mut action).unwrap();
    assert!(matches!(
        validate_unit(&state, id, 41, &mut action),
        Err(Reason::CommandRejected)
    ));
    let mut next = capture::demo_sample(5100);
    next.local.units[0].native_id = Some(40);
    state.publish(1, next);
    assert!(matches!(
        validate_unit(&state, id, 40, &mut action),
        Err(Reason::CommandRejected)
    ));
    state.begin_match(2, 2, None);
    assert!(matches!(
        validate_unit(&state, id, 40, &mut action),
        Err(Reason::MatchChanged)
    ));
}

#[test]
fn deployment_checks_life_mode_and_map_bounds_without_lowering_water_targets() {
    use ra3_agent_game::{AbilityTarget, MapTerrain, UnitOrder};
    use unit_command::{AbilityTargetKind, NativeAbility, NativeCapabilities};

    let state = GameState::new(Source::Native);
    state.begin_match(1, 2, None);
    let id = state.match_id().unwrap();
    state.set_match_terrain(
        1,
        MapTerrain {
            name: "sea".into(),
            width: 100,
            height: 100,
            step: 100,
            columns: 2,
            rows: 2,
            water_height: Some(150.),
            elevations: vec![100.; 4],
            landmarks: None,
            preview: None,
        },
    );
    let mut sample = capture::demo_sample(5000);
    let actor = &mut sample.local.units[0];
    actor.native_id = Some(40);
    actor.object.type_id = "0xF0455D99".into();
    actor.weapon_mode = Some("移动形态");
    actor.native_control = Some(NativeCapabilities {
        direct_attack: None,
        stance: None,
        mode: None,
        abilities: vec![NativeAbility {
            id: "deploy",
            label: "展开船坞",
            target: AbilityTargetKind::Position,
        }],
    });
    state.publish(1, sample.clone());
    let deploy = |target| {
        let mut order = UnitOrder::UseAbility {
            id: "deploy".into(),
            target,
        };
        validate_unit(&state, id, 40, &mut order)?;
        assert!(matches!(order, UnitOrder::UseAbility { target: actual, .. } if actual == target));
        Ok::<(), Reason>(())
    };
    let sea = AbilityTarget::Position([50., 100., 150.]);
    deploy(sea).unwrap();
    assert_eq!(deploy(AbilityTarget::None), Err(Reason::TargetUnavailable));
    for point in [
        [f32::NAN, 50., 150.],
        [50., f32::INFINITY, 150.],
        [50., 50., 65_537.],
        [-1., 50., 150.],
        [50., 101., 150.],
    ] {
        assert_eq!(
            deploy(AbilityTarget::Position(point)),
            Err(Reason::InvalidPoint)
        );
    }
    sample.local.units[0].weapon_mode = Some("部署中");
    state.publish(1, sample.clone());
    assert_eq!(deploy(sea), Err(Reason::CommandRejected));
    sample.local.units[0].weapon_mode = Some("移动形态");
    sample.local.units[0]
        .object
        .health
        .as_mut()
        .unwrap()
        .current = 0.;
    state.publish(1, sample.clone());
    assert_eq!(deploy(sea), Err(Reason::UnitUnavailable));
    sample.local.units[0].object.health = None;
    state.publish(1, sample);
    assert_eq!(deploy(sea), Err(Reason::UnitUnavailable));
}

#[test]
fn object_abilities_require_visible_enemies_but_allow_friendly_infantry() {
    use ra3_agent_game::{AbilityTarget, UnitOrder};
    use unit_command::{AbilityTargetKind, NativeAbility, NativeCapabilities};

    let state = GameState::new(Source::Native);
    state.begin_match(1, 2, None);
    let id = state.match_id().unwrap();
    let mut sample = capture::demo_sample(5000);
    let actor = &mut sample.local.units[0];
    actor.native_id = Some(40);
    actor.native_control = Some(NativeCapabilities {
        direct_attack: None,
        stance: None,
        mode: None,
        abilities: vec![
            NativeAbility {
                id: "shrink_ray",
                label: "缩小光线",
                target: AbilityTargetKind::EnemyVehicle,
            },
            NativeAbility {
                id: "disguise",
                label: "伪装",
                target: AbilityTargetKind::Infantry,
            },
        ],
    });
    let use_on = |ability: &str, target_id| {
        validate_unit(
            &state,
            id,
            40,
            &mut UnitOrder::UseAbility {
                id: ability.into(),
                target: AbilityTarget::Unit(target_id),
            },
        )
    };
    let ally = &mut sample.allies.as_mut().unwrap()[0].units[0];
    ally.target_id = Some(81);
    ally.target_kind = Some(TargetUnitKind::Infantry);
    sample.local.units[2].target_id = Some(82);
    sample.local.units[2].target_kind = Some(TargetUnitKind::Infantry);

    // Even when the old target ID is still present, recheck the latest sighting.
    for (ability, kind) in [
        ("shrink_ray", TargetUnitKind::Vehicle),
        ("disguise", TargetUnitKind::Infantry),
    ] {
        for visibility in [
            Some(Visibility::Visible),
            Some(Visibility::Hidden),
            Some(Visibility::Unknown),
            None,
        ] {
            let enemy = &mut sample.enemies.as_mut().unwrap()[0].units[0];
            enemy.target_id = Some(90);
            enemy.target_kind = Some(kind);
            enemy.local_visibility = visibility;
            state.publish(1, sample.clone());
            if matches!(visibility, Some(Visibility::Visible)) {
                use_on(ability, 90).unwrap();
            } else {
                assert_eq!(use_on(ability, 90), Err(Reason::TargetUnavailable));
            }
        }
    }
    use_on("disguise", 81).unwrap();
    use_on("disguise", 82).unwrap();
}

#[test]
fn naval_kamikaze_requires_a_visible_living_surface_vehicle() {
    use crate::api::telemetry::UnitPose;
    use ra3_agent_game::{AbilityTarget, UnitOrder};
    use unit_command::{AbilityTargetKind, NativeAbility, NativeCapabilities};

    let state = GameState::new(Source::Native);
    state.begin_match(1, 2, None);
    let id = state.match_id().unwrap();
    let mut sample = capture::demo_sample(5000);
    let actor = &mut sample.local.units[0];
    actor.native_id = Some(40);
    actor.object.type_id = "0xCEDA61FD".into();
    actor.native_control = Some(NativeCapabilities {
        direct_attack: None,
        stance: None,
        mode: None,
        abilities: vec![NativeAbility {
            id: "kamikaze",
            label: "自爆突袭",
            target: AbilityTargetKind::EnemyVehicle,
        }],
    });
    let enemy = &mut sample.enemies.as_mut().unwrap()[0].units[0];
    enemy.object.type_id = "0x8D0A384A".into();
    enemy.target_id = Some(90);
    enemy.observation_id = Some("90".into());
    enemy.target_kind = Some(TargetUnitKind::Vehicle);
    enemy.local_visibility = Some(Visibility::Visible);
    enemy.pose = Some(UnitPose {
        facing: None,
        over_water: true,
        airborne: Some(false),
        submerged: Some(false),
    });
    let submit = |target| {
        validate_unit(
            &state,
            id,
            40,
            &mut UnitOrder::UseAbility {
                id: "kamikaze".into(),
                target,
            },
        )
    };
    let target = AbilityTarget::Unit(90);
    state.publish(1, sample.clone());
    submit(target).unwrap();
    assert_eq!(submit(AbilityTarget::None), Err(Reason::TargetUnavailable));
    for change in [
        |unit: &mut Unit| unit.pose = None,
        |unit: &mut Unit| unit.pose.as_mut().unwrap().over_water = false,
        |unit: &mut Unit| unit.pose.as_mut().unwrap().airborne = None,
        |unit: &mut Unit| unit.pose.as_mut().unwrap().airborne = Some(true),
        |unit: &mut Unit| unit.pose.as_mut().unwrap().submerged = None,
        |unit: &mut Unit| unit.pose.as_mut().unwrap().submerged = Some(true),
        |unit: &mut Unit| unit.local_visibility = Some(Visibility::Hidden),
        |unit: &mut Unit| unit.object.health = None,
        |unit: &mut Unit| unit.object.type_id = "0x07B91527".into(),
        |unit: &mut Unit| unit.observation_id = Some("91".into()),
        |unit: &mut Unit| unit.containment = Some("transported"),
    ] {
        let mut next = sample.clone();
        change(&mut next.enemies.as_mut().unwrap()[0].units[0]);
        state.publish(1, next);
        assert_eq!(submit(target), Err(Reason::TargetUnavailable));
    }
}

#[test]
fn naval_ramming_requires_water_and_normalizes_the_height() {
    use ra3_agent_game::{AbilityTarget, MapTerrain, UnitOrder};
    use unit_command::{AbilityTargetKind, NativeAbility, NativeCapabilities};
    let state = GameState::new(Source::Native);
    state.begin_match(1, 2, None);
    let id = state.match_id().unwrap();
    let mut sample = capture::demo_sample(5000);
    let actor = &mut sample.local.units[0];
    actor.native_id = Some(40);
    actor.object.type_id = "0xFC5E3314".into();
    actor.native_control = Some(NativeCapabilities {
        direct_attack: None,
        stance: None,
        mode: None,
        abilities: vec![NativeAbility {
            id: "ramming_speed",
            label: "撞击速度",
            target: AbilityTargetKind::Position,
        }],
    });
    let ram = |x| {
        let mut order = UnitOrder::UseAbility {
            id: "ramming_speed".into(),
            target: AbilityTarget::Position([x, 25., 999.]),
        };
        validate_unit(&state, id, 40, &mut order)?;
        assert!(matches!(
            order,
            UnitOrder::UseAbility {
                target: AbilityTarget::Position([_, _, 150.]),
                ..
            }
        ));
        Ok::<(), Reason>(())
    };
    state.publish(1, sample.clone());
    assert_eq!(ram(0.), Err(Reason::SnapshotUnavailable));
    state.set_match_terrain(
        1,
        MapTerrain {
            name: "coast".into(),
            width: 100,
            height: 100,
            step: 100,
            columns: 2,
            rows: 2,
            water_height: Some(150.),
            elevations: vec![100., 200., 100., 200.],
            landmarks: None,
            preview: None,
        },
    );
    state.publish(1, sample);
    ram(25.).unwrap();
    for x in [75., -1., 101., f32::NAN] {
        assert_eq!(ram(x), Err(Reason::InvalidPoint));
    }
}

#[test]
fn production_uses_the_requested_match_and_fresh_snapshot() {
    let state = GameState::new(Source::Native);
    state.begin_match(1, 2, None);
    let id = state.match_id().unwrap();
    let prepare = || prepare_production(&state, id, "237", Action::Sell {});
    assert!(matches!(prepare(), Err(Reason::SnapshotUnavailable)));
    state.publish(1, capture::demo_sample(5000));
    assert!(matches!(prepare(), Err(Reason::UnitUnavailable)));
    state.invalidate_snapshot();
    assert!(matches!(prepare(), Err(Reason::SnapshotUnavailable)));
    state.begin_match(2, 2, None);
    assert!(matches!(prepare(), Err(Reason::MatchChanged)));
}

#[test]
fn protocol_spending_is_local_and_requires_a_current_listed_choice() {
    use crate::api::telemetry::Faction;
    let state = GameState::new(Source::Native);
    state.begin_match(1, 2, None);
    let id = state.match_id().unwrap();
    let mut sample = capture::demo_sample(5000);
    let tech = 0xDD6C4C5B;
    let purchase = || validate_protocol(&state, id, tech);
    sample.local.player.selectable_protocols = Some(vec![tech]);
    state.publish(1, sample.clone());
    assert!(matches!(purchase(), Err(Reason::ProtocolUnavailable)));
    sample.local.player.protocols = Some(Vec::new());
    state.publish(1, sample.clone());
    purchase().unwrap();
    assert!(matches!(
        validate_protocol(&state, id, 1),
        Err(Reason::ProtocolUnavailable)
    ));
    sample.local.player.faction = Some(Faction::Soviet);
    state.publish(1, sample.clone());
    assert!(matches!(purchase(), Err(Reason::ProtocolUnavailable)));
    sample.local.player.faction = Some(Faction::Allies);
    sample.local.player.protocol_points = Some(0);
    state.publish(1, sample.clone());
    assert!(matches!(purchase(), Err(Reason::ProtocolUnavailable)));
    sample.local.player.protocol_points = Some(1);
    sample.local.player.protocols = None;
    state.publish(1, sample);
    assert!(matches!(purchase(), Err(Reason::ProtocolUnavailable)));
    state.invalidate_snapshot();
    assert!(matches!(purchase(), Err(Reason::SnapshotUnavailable)));
}
