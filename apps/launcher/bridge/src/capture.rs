use std::{sync::Arc, time::Duration};

use tokio::time::{MissedTickBehavior, interval};

use crate::state::{
    BuildSupport, GamePhase, GameState, Player, PlayerTelemetry, Position, Telemetry, Unit,
};

#[cfg(windows)]
pub use super::native_capture::run as native;

pub(super) const CAPTURE_INTERVAL: Duration = Duration::from_millis(500);

const DEMO_PLAYER_ID: u32 = 2;
const DEMO_CYCLE_MS: u128 = 44_000;

#[cfg(not(windows))]
pub async fn native(_state: Arc<GameState>) {
    std::future::pending().await
}

pub async fn demo(state: Arc<GameState>) {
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
            state.publish(match_key, demo_sample(cycle_ms));
        }
    }
}

fn demo_sample(cycle_ms: u32) -> Telemetry {
    let seconds = f64::from(cycle_ms) / 1_000.0;
    let types = [
        ("Peacekeeper", "维和步兵"),
        ("JavelinSoldier", "标枪导弹兵"),
        ("GuardianTank", "守护者坦克"),
        ("RiptideACV", "激流 ACV"),
        ("Prospector", "采矿车"),
        ("ApolloFighter", "阿波罗战斗机"),
    ];
    let units = types
        .into_iter()
        .enumerate()
        .map(|(index, (type_id, name))| Unit {
            type_id: type_id.into(),
            name: name.into(),
            position: Position {
                x: 3201.5 + index as f64 * 27.2 + seconds * 1.8,
                y: 2870.0 - index as f64 * 19.4,
                z: if type_id == "ApolloFighter" {
                    84.0
                } else {
                    22.1
                },
            },
        })
        .collect::<Vec<_>>();
    Telemetry {
        local: PlayerTelemetry {
            player: Player {
                id: DEMO_PLAYER_ID,
                credits: Some(8_300 + (cycle_ms * 75 / 1_000) as i32),
            },
            unit_count: units.len() as u32,
            units,
        },
        allies: Some(vec![
            PlayerTelemetry {
                player: Player {
                    id: 3,
                    credits: Some(6_200 + (cycle_ms * 50 / 1_000) as i32),
                },
                unit_count: 1,
                units: vec![Unit {
                    type_id: "HammerTank".into(),
                    name: "铁锤坦克".into(),
                    position: Position {
                        x: 3680.0,
                        y: 3020.0 + seconds * 2.0,
                        z: 22.1,
                    },
                }],
            },
            PlayerTelemetry {
                player: Player {
                    id: 4,
                    credits: Some(4_900),
                },
                unit_count: 0,
                units: Vec::new(),
            },
        ]),
    }
}
