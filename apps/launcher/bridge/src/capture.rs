use std::{sync::Arc, time::Duration};

use tokio::time::{MissedTickBehavior, interval};

use crate::state::{BuildSupport, GamePhase, GameState, Player, Position, Telemetry, Unit};

#[cfg(windows)]
pub use super::native_capture::run as native;

const DEMO_PLAYER_ID: u32 = 2;

#[cfg(not(windows))]
pub async fn native(_state: Arc<GameState>) {
    std::future::pending().await
}

pub async fn demo(state: Arc<GameState>) {
    state.set_build(Some("demo-ra3".into()), BuildSupport::Supported);
    let mut clock = interval(Duration::from_secs(1));
    clock.set_missed_tick_behavior(MissedTickBehavior::Skip);
    for elapsed in 0u32.. {
        clock.tick().await;
        let cycle = elapsed % 44;
        if cycle < 3 {
            state.set_phase(GamePhase::Menu);
        } else if cycle < 5 {
            state.set_phase(GamePhase::Loading);
        } else if cycle < 30 {
            let match_key = u64::from(elapsed / 44);
            state.begin_match(match_key, DEMO_PLAYER_ID, None);
            state.publish(match_key, demo_sample(cycle));
        }
    }
}

fn demo_sample(step: u32) -> Telemetry {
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
                x: 3201.5 + index as f64 * 27.2 + f64::from(step) * 1.8,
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
        player: Player {
            id: DEMO_PLAYER_ID,
            credits: Some(8_300 + step as i32 * 75),
        },
        unit_count: units.len() as u32,
        units,
    }
}
