use std::sync::{Arc, LazyLock};

use tokio::time::{MissedTickBehavior, interval};

use super::{DemoBackend, production::BARRACKS_IDS, units as demo_units};
use crate::api::telemetry::{
    BuildSupport, Building, EnemyTelemetry, Faction, GamePhase, Health, Player, PlayerTelemetry,
    Position, Power, ProductionItem, Protocol, ProtocolState, TargetUnitKind, Telemetry, Terrain,
    Unit, UnitPose, Visibility, WorldObject,
};
use crate::{runtime::CAPTURE_INTERVAL, state::GameState};

const DEMO_PLAYER_ID: u32 = 2;
const DEMO_CYCLE_MS: u128 = 44_000;

pub(crate) static TERRAIN: LazyLock<Terrain> = LazyLock::new(|| {
    let (width, height, step) = (5800, 4600, 50);
    let (columns, rows) = (width / step + 1, height / step + 1);
    let mut elevations = Vec::with_capacity((columns * rows) as usize);
    for row in 0..rows {
        for col in 0..columns {
            let (x, y) = ((col * step) as i32, (row * step) as i32);
            // Keep the starting area on land and the short obstacle west of it under water.
            // Sample the shoreline at water level so interpolation preserves its position.
            let coast = (x - 2200)
                .min(y - 1800)
                .min(width as i32 - x)
                .min(height as i32 - y);
            let pond = ((x - 2850).abs() - 50).max((y - 2850).abs() - 150);
            elevations.push(match coast.min(pond) {
                ..0 => -10.0,
                0 => 0.0,
                _ => 22.1,
            });
        }
    }
    Terrain {
        name: "演示地图".into(),
        width,
        height,
        step,
        columns,
        rows,
        water_height: Some(0.0),
        elevations,
        landmarks: None,
    }
});

pub async fn run(state: Arc<GameState>, demo: Arc<DemoBackend>) {
    state.set_build(Some("demo-ra3".into()), BuildSupport::Supported);
    let mut clock = interval(CAPTURE_INTERVAL);
    clock.set_missed_tick_behavior(MissedTickBehavior::Skip);
    for tick in 0u32.. {
        clock.tick().await;
        let elapsed_ms = (CAPTURE_INTERVAL * tick).as_millis();
        let cycle_ms = (elapsed_ms % DEMO_CYCLE_MS) as u32;
        if cycle_ms < 3_000 {
            state.set_phase(GamePhase::Menu);
        } else if cycle_ms < 5_000 {
            state.set_phase(GamePhase::Loading);
        } else if cycle_ms < 30_000 {
            let match_key = (elapsed_ms / DEMO_CYCLE_MS) as u64;
            state.begin_match(match_key, DEMO_PLAYER_ID, None);
            demo.publish(match_key, demo_sample(cycle_ms));
        }
        // Coalesce any immediate demo command updates with the next tick, even
        // during the pause used to exercise stale snapshots.
        state.notify();
    }
}

pub(crate) fn demo_sample(cycle_ms: u32) -> Telemetry {
    let seconds = f64::from(cycle_ms) / 1_000.0;
    let switched = (cycle_ms / 4_000).is_multiple_of(2);
    let local_units = [
        ("Peacekeeper", "维和步兵", (91.0, 150.0), Some("霰弹枪")),
        ("Peacekeeper", "维和步兵", (150.0, 150.0), Some("盾牌")),
        (
            "JavelinSoldier",
            "标枪导弹兵",
            (100.0, 100.0),
            Some("常规导弹"),
        ),
        (
            "GuardianTank",
            "守护者坦克",
            (124.0, 480.0),
            Some("目标指示器"),
        ),
        ("Prospector", "采矿车", (500.0, 500.0), Some("移动形态")),
        (
            "ApolloFighter",
            "阿波罗战斗机",
            (210.0, 250.0),
            Some("常规"),
        ),
        ("Peacekeeper", "维和步兵", (150.0, 150.0), Some("霰弹枪")),
        ("Peacekeeper", "维和步兵", (150.0, 150.0), Some("霰弹枪")),
        (
            "JavelinSoldier",
            "标枪导弹兵",
            (100.0, 100.0),
            Some("常规导弹"),
        ),
        ("AttackDog", "警犬", (100.0, 100.0), None),
        ("AttackDog", "警犬", (100.0, 100.0), None),
    ];
    let units = local_units
        .into_iter()
        .enumerate()
        .map(|(index, (type_id, name, health, weapon_mode))| {
            let mut unit = Unit {
                pose: None,
                object: demo_object(
                    type_id,
                    name,
                    [
                        3201.5 + index as f64 * 27.2,
                        2870.0 - index as f64 * 19.4,
                        if type_id == "ApolloFighter" {
                            84.0
                        } else {
                            22.1
                        },
                    ],
                    health,
                ),
                weapon_mode,
                containment: (index == 1).then_some("garrisoned"),
                unload_container_id: None,
                local_visibility: None,
                observation_id: None,
                faction: Some(Faction::Allies),
                native_id: None,
                target_id: None,
                target_kind: None,
                native_control: None,
                control: None,
            };
            demo_units::configure(&mut unit, format!("starting-{index}"));
            unit
        })
        .collect::<Vec<_>>();
    let buildings = vec![
        Building {
            structure_ready: None,
            weapon_mode: None,
            local_visibility: None,
            instance_id: None,
            trainable: None,
            native_control: None,
            object: demo_object(
                "AlliedConstructionYard",
                "盟军建造场",
                [3070.0, 2895.5, 22.1],
                (5000.0, 5000.0),
            ),
            production: Some(vec![]),
        },
        Building {
            structure_ready: None,
            weapon_mode: None,
            local_visibility: None,
            instance_id: Some(BARRACKS_IDS[0].into()),
            trainable: None,
            native_control: None,
            object: demo_object(
                "AlliedBarracks",
                "新兵训练营",
                [3132.6, 2815.0, 22.1],
                (870.0, 1000.0),
            ),
            production: Some(vec![]),
        },
        Building {
            structure_ready: None,
            weapon_mode: None,
            local_visibility: None,
            instance_id: Some(BARRACKS_IDS[1].into()),
            trainable: None,
            native_control: None,
            object: demo_object(
                "AlliedBarracks",
                "新兵训练营",
                [3260.0, 2821.0, 22.1],
                (1000.0, 1000.0),
            ),
            production: Some(vec![]),
        },
        Building {
            structure_ready: None,
            weapon_mode: None,
            local_visibility: None,
            instance_id: None,
            trainable: None,
            native_control: None,
            object: demo_object(
                "AlliedRefinery",
                "盟军矿石精炼厂",
                [3190.0, 2787.2, 22.1],
                (1700.0, 2000.0),
            ),
            production: None,
        },
    ];
    let map_buildings = vec![
        Building {
            structure_ready: None,
            weapon_mode: None,
            local_visibility: None,
            instance_id: None,
            trainable: None,
            native_control: None,
            object: demo_object(
                "OilDerrick",
                "钻油塔",
                [3534.2, 2940.5, 21.1],
                (700.0, 1000.0),
            ),
            production: None,
        },
        Building {
            structure_ready: None,
            weapon_mode: None,
            local_visibility: None,
            instance_id: None,
            trainable: None,
            native_control: None,
            object: demo_object(
                "ObservationPostTechStructure",
                "前线哨塔",
                [3996.0, 2949.7, 35.0],
                (1000.0, 1000.0),
            ),
            production: None,
        },
        Building {
            structure_ready: None,
            weapon_mode: None,
            local_visibility: None,
            instance_id: None,
            trainable: None,
            native_control: None,
            object: demo_object(
                "GarageTechStructure",
                "车库",
                [3886.3, 2648.9, 22.1],
                (1200.0, 1200.0),
            ),
            production: None,
        },
    ];
    let mut enemy_units = [Visibility::Visible, Visibility::Hidden, Visibility::Unknown]
        .into_iter()
        .enumerate()
        .map(|(index, visibility)| Unit {
            // Scripted land patrol facing +Y. Never publish the other two tanks' poses.
            pose: matches!(visibility, Visibility::Visible).then_some(UnitPose {
                facing: Some(std::f32::consts::FRAC_PI_2),
                over_water: false,
                submerged: None,
                airborne: Some(false),
            }),
            object: demo_object(
                "TsunamiTank",
                "海啸坦克",
                [3800.0 + index as f64 * 180.0, 2880.0 + seconds * 1.5, 22.1],
                (315.0 + index as f32 * 45.0, 450.0),
            ),
            weapon_mode: Some("常规"),
            containment: None,
            unload_container_id: None,
            local_visibility: Some(visibility),
            observation_id: matches!(visibility, Visibility::Visible)
                .then(|| format!("enemy-tank-{index}")),
            faction: Some(Faction::Japan),
            native_id: None,
            target_id: None,
            target_kind: Some(TargetUnitKind::Vehicle),
            native_control: None,
            control: None,
        })
        .collect::<Vec<_>>();
    enemy_units.push(Unit {
        pose: None,
        object: demo_object(
            "ImperialWarrior",
            "帝国武士",
            [3735.0, 2800.0, 22.1],
            (150.0, 150.0),
        ),
        weapon_mode: None,
        containment: None,
        unload_container_id: None,
        local_visibility: Some(Visibility::Visible),
        observation_id: Some("enemy-infantry".into()),
        faction: Some(Faction::Japan),
        native_id: None,
        target_id: None,
        target_kind: Some(TargetUnitKind::Infantry),
        native_control: None,
        control: None,
    });
    let enemy_buildings = vec![
        Building {
            structure_ready: None,
            weapon_mode: None,
            local_visibility: Some(Visibility::Visible),
            instance_id: None,
            trainable: None,
            native_control: None,
            object: demo_object(
                "0x356FA3A9",
                "帝国建造场",
                [4732.0, 3411.0, 28.0],
                (5000.0, 5000.0),
            ),
            production: None,
        },
        Building {
            structure_ready: None,
            weapon_mode: None,
            local_visibility: Some(if switched {
                Visibility::Visible
            } else {
                Visibility::Hidden
            }),
            instance_id: None,
            trainable: None,
            native_control: None,
            object: demo_object(
                "0x04F32965",
                "瞬息道场",
                [4828.0, 3502.0, 28.0],
                (850.0, 1000.0),
            ),
            production: None,
        },
        Building {
            structure_ready: None,
            weapon_mode: None,
            local_visibility: None,
            instance_id: None,
            trainable: None,
            native_control: None,
            object: demo_object(
                "0x309480DD",
                "瞬息发电机",
                [4893.0, 3441.0, 28.0],
                (1000.0, 1000.0),
            ),
            production: None,
        },
    ];
    Telemetry {
        local: PlayerTelemetry {
            player: Player {
                id: DEMO_PLAYER_ID,
                color: Some("#324BC8".into()),
                faction: Some(Faction::Allies),
                credits: Some(8_300 + (cycle_ms * 75 / 1_000) as i32),
                power: Some(Power {
                    generated: if cycle_ms < 12_000 { 100 } else { 200 },
                    consumed: if cycle_ms < 8_000 { 80 } else { 120 },
                }),
                selectable_protocols: None,
                protocol_points: Some(2 + cycle_ms / 12_000),
                protocols: Some(vec![
                    Protocol {
                        id: 0x0A255943,
                        name: "侦察扫描",
                        state: ProtocolState::Active,
                        cooldown_seconds: None,
                    },
                    Protocol {
                        id: 0xDD6C4C5B,
                        name: "先进航空学",
                        state: ProtocolState::Passive,
                        cooldown_seconds: None,
                    },
                ]),
            },
            unit_count: units.len() as u32,
            units,
            unit_roster: None,
            building_count: buildings.len() as u32,
            buildings,
        },
        allies: Some(vec![
            PlayerTelemetry {
                player: Player {
                    id: 3,
                    color: Some("#F0D719".into()),
                    faction: Some(Faction::Soviet),
                    credits: Some(6_200 + (cycle_ms * 50 / 1_000) as i32),
                    power: Some(Power {
                        generated: 150,
                        consumed: 100,
                    }),
                    selectable_protocols: None,
                    protocol_points: Some(1),
                    protocols: Some(vec![Protocol {
                        id: 0x9584D47B,
                        name: "重机蹂躏",
                        state: ProtocolState::Passive,
                        cooldown_seconds: None,
                    }]),
                },
                unit_count: 1,
                units: vec![Unit {
                    pose: None,
                    object: demo_object(
                        "HammerTank",
                        "铁锤坦克",
                        [3680.0, 3020.0 + seconds * 2.0, 22.1],
                        (460.0, 550.0),
                    ),
                    weapon_mode: Some(if switched { "吸血光束" } else { "主炮" }),
                    containment: None,
                    unload_container_id: None,
                    local_visibility: None,
                    observation_id: Some("ally-hammer".into()),
                    faction: Some(Faction::Soviet),
                    native_id: None,
                    target_id: None,
                    target_kind: None,
                    native_control: None,
                    control: None,
                }],
                unit_roster: None,
                building_count: 1,
                buildings: vec![Building {
                    structure_ready: None,
                    weapon_mode: None,
                    local_visibility: None,
                    instance_id: None,
                    trainable: None,
                    native_control: None,
                    object: demo_object(
                        "SovietWarFactory",
                        "战争工厂",
                        [3730.5, 3111.5, 22.1],
                        (2000.0, 2000.0),
                    ),
                    production: Some(vec![ProductionItem {
                        id: None,
                        type_id: "HammerTank".into(),
                        name: Some("铁锤坦克"),
                        progress: Some(42.0),
                        state: None,
                    }]),
                }],
            },
            PlayerTelemetry {
                player: Player {
                    id: 4,
                    color: Some("#E17314".into()),
                    faction: Some(Faction::Japan),
                    credits: Some(4_900),
                    power: Some(Power {
                        generated: 0,
                        consumed: 0,
                    }),
                    selectable_protocols: None,
                    protocol_points: Some(0),
                    protocols: Some(Vec::new()),
                },
                unit_count: 1,
                units: vec![Unit {
                    pose: Some(UnitPose {
                        facing: None,
                        over_water: false,
                        submerged: None,
                        airborne: Some(switched),
                    }),
                    object: demo_object(
                        "MechaTengu",
                        "天狗机甲",
                        [3550.0, 2980.0, if switched { 84.0 } else { 22.1 }],
                        (275.0, 300.0),
                    ),
                    weapon_mode: Some(if switched {
                        "战机形态"
                    } else {
                        "机甲形态"
                    }),
                    containment: None,
                    unload_container_id: None,
                    local_visibility: None,
                    observation_id: Some("ally-tengu".into()),
                    faction: Some(Faction::Japan),
                    native_id: None,
                    target_id: None,
                    target_kind: None,
                    native_control: None,
                    control: None,
                }],
                unit_roster: None,
                building_count: 0,
                buildings: Vec::new(),
            },
        ]),
        enemies: Some(vec![EnemyTelemetry {
            player_id: 5,
            color: Some("#E61414".into()),
            faction: Some(Faction::Japan),
            unit_count: enemy_units.len() as u32,
            units: enemy_units,
            building_count: enemy_buildings.len() as u32,
            buildings: enemy_buildings,
        }]),
        map_building_count: map_buildings.len() as u32,
        map_buildings,
    }
}

fn demo_object(
    type_id: &str,
    name: &str,
    [x, y, z]: [f64; 3],
    (current, max): (f32, f32),
) -> WorldObject {
    WorldObject {
        type_id: type_id.into(),
        name: name.into(),
        position: Position { x, y, z },
        health: Some(Health { current, max }),
        veterancy: None,
        shrunk: None,
        no_attack: None,
    }
}

#[cfg(test)]
#[test]
fn demo_pose_tracks_scripted_units_only() {
    for (time, airborne) in [(5_000, false), (8_000, true)] {
        let sample = demo_sample(time);
        let tengu = sample
            .allies
            .iter()
            .flatten()
            .flat_map(|ally| &ally.units)
            .find(|unit| unit.object.type_id == "MechaTengu")
            .unwrap();
        let pose = tengu.pose.unwrap();
        assert_eq!(pose.airborne, Some(airborne));
        assert_eq!(pose.facing, None);
        assert_eq!(pose.submerged, None);
        assert_eq!(tengu.object.position.z, if airborne { 84. } else { 22.1 });
        let tanks = &sample.enemies.unwrap()[0].units;
        let visible = tanks[0].pose.unwrap();
        assert_eq!(visible.facing, Some(std::f32::consts::FRAC_PI_2));
        assert_eq!(visible.airborne, Some(false));
        assert!(!visible.over_water);
        assert!(tanks.iter().skip(1).all(|unit| unit.pose.is_none()));
    }
}
