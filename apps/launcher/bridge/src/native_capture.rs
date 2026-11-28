use std::{sync::Arc, time::Duration};

use ra3_agent_game::{BuildSupport as GameBuildSupport, GameInspection, Observation, find_game};
use tokio::time::{MissedTickBehavior, interval};

use crate::state::{BuildSupport, GamePhase, GameState};

pub async fn run(state: Arc<GameState>) {
    let mut clock = interval(Duration::from_secs(1));
    clock.set_missed_tick_behavior(MissedTickBehavior::Skip);

    let mut observed_process = None;
    let mut inspection: Option<GameInspection> = None;
    let mut current_match = None;
    let mut match_sequence = 0;
    let mut reported_error = false;

    loop {
        clock.tick().await;

        let observation = (|| {
            let game = find_game()?;
            if observed_process != game {
                current_match = None;
                observed_process = None;
                inspection = None;
                match game.as_ref() {
                    Some(game) => {
                        state.set_build(None, BuildSupport::Unknown);
                        let checked_game = game.inspect()?;
                        let support = match checked_game.support {
                            GameBuildSupport::Unknown => BuildSupport::Unknown,
                            GameBuildSupport::Supported => BuildSupport::Supported,
                            GameBuildSupport::Unsupported => BuildSupport::Unsupported,
                        };
                        state.set_build(checked_game.fingerprint.clone(), support);
                        inspection = Some(checked_game);
                    }
                    None => state.disconnect(),
                }
                observed_process = game;
            }

            match inspection.as_ref() {
                Some(game) => game.observe_match(),
                None => Ok(None),
            }
        })();

        match observation {
            Ok(Some(Observation::InMatch {
                player: current,
                credits,
            })) => {
                let player_id = current.player_id;
                if current_match.as_ref() != Some(&current) {
                    match_sequence += 1;
                    current_match = Some(current);
                }
                state.begin_match(match_sequence, player_id, credits);
                reported_error = false;
            }
            Ok(Some(observation)) => {
                current_match = None;
                state.set_phase(match observation {
                    Observation::Menu => GamePhase::Menu,
                    _ => GamePhase::Loading,
                });
                reported_error = false;
            }
            Ok(None) => reported_error = false,
            Err(error) => {
                if inspection
                    .as_ref()
                    .is_some_and(|game| game.support == GameBuildSupport::Supported)
                {
                    current_match = None;
                    state.set_phase(GamePhase::Unknown);
                }
                if !reported_error {
                    eprintln!("cannot read native RA3 state: {error}");
                    reported_error = true;
                }
            }
        }
    }
}
