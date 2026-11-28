use std::{
    io,
    sync::Arc,
    time::{Duration, Instant},
};

use ra3_agent_game::{
    BuildSupport as GameBuildSupport, DetectedGame, GameInspection, LocalMatch, Observation,
    UnitSnapshot, find_game,
};
use tokio::{
    task::spawn_blocking,
    time::{MissedTickBehavior, interval},
};

use crate::state::{BuildSupport, GamePhase, GameState, Player, Position, Telemetry, Unit};

const UNIT_SCAN_INTERVAL: Duration = Duration::from_secs(3);

pub async fn run(state: Arc<GameState>) {
    let mut clock = interval(Duration::from_secs(1));
    clock.set_missed_tick_behavior(MissedTickBehavior::Skip);

    let mut capture = NativeCapture::default();
    loop {
        clock.tick().await;
        let state = Arc::clone(&state);
        capture = spawn_blocking(move || {
            capture.poll(&state);
            capture
        })
        .await
        .expect("native RA3 capture worker");
    }
}

#[derive(Default)]
struct NativeCapture {
    observed_process: Option<DetectedGame>,
    inspection: Option<GameInspection>,
    current_match: Option<LocalMatch>,
    match_sequence: u64,
    last_unit_scan: Option<Instant>,
    reported_observation_error: bool,
    reported_unit_error: bool,
}

impl NativeCapture {
    fn poll(&mut self, state: &GameState) {
        match self.observe(state) {
            Ok(Some(Observation::InMatch {
                player: current,
                credits,
                units,
            })) => {
                let player_id = current.player_id;
                if self.current_match.as_ref() != Some(&current) {
                    self.reset_match();
                    self.match_sequence += 1;
                    self.current_match = Some(current);
                }
                state.begin_match(self.match_sequence, player_id, credits);
                if let Some(sample) = units {
                    self.publish_units(
                        state,
                        Player {
                            id: player_id,
                            credits,
                        },
                        sample,
                    );
                }
                self.reported_observation_error = false;
            }
            Ok(Some(observation)) => {
                self.reset_match();
                state.set_phase(match observation {
                    Observation::Menu => GamePhase::Menu,
                    _ => GamePhase::Loading,
                });
                self.reported_observation_error = false;
            }
            Ok(None) => self.reported_observation_error = false,
            Err(error) => {
                if self
                    .inspection
                    .as_ref()
                    .is_some_and(|game| game.support == GameBuildSupport::Supported)
                {
                    self.reset_match();
                    state.set_phase(GamePhase::Unknown);
                }
                if !self.reported_observation_error {
                    eprintln!("cannot read native RA3 state: {error}");
                    self.reported_observation_error = true;
                }
            }
        }
    }

    fn publish_units(
        &mut self,
        state: &GameState,
        player: Player,
        result: io::Result<UnitSnapshot>,
    ) {
        self.last_unit_scan = Some(Instant::now());
        let sample = match result {
            Ok(sample) => sample,
            Err(error) => {
                if !self.reported_unit_error {
                    eprintln!("cannot read native RA3 units: {error}");
                    self.reported_unit_error = true;
                }
                return;
            }
        };
        self.reported_unit_error = false;
        let units = sample
            .units
            .into_iter()
            .map(|unit| {
                let [x, y, z] = unit.position.map(f64::from);
                Unit {
                    type_id: format!("0x{:08X}", unit.template_hash),
                    name: unit.name.into(),
                    position: Position { x, y, z },
                }
            })
            .collect();
        state.publish(
            self.match_sequence,
            Telemetry {
                player,
                unit_count: sample.unit_count,
                units,
            },
        );
    }

    fn observe(&mut self, state: &GameState) -> io::Result<Option<Observation>> {
        let game = find_game()?;
        if self.observed_process != game {
            self.reset_match();
            self.observed_process = None;
            self.inspection = None;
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
                    self.inspection = Some(checked_game);
                }
                None => state.disconnect(),
            }
            self.observed_process = game;
        }

        let scan_due = self
            .last_unit_scan
            .is_none_or(|last| last.elapsed() >= UNIT_SCAN_INTERVAL);
        match self.inspection.as_ref() {
            Some(game) => game.observe_match(scan_due),
            None => Ok(None),
        }
    }

    fn reset_match(&mut self) {
        self.current_match = None;
        self.last_unit_scan = None;
        self.reported_unit_error = false;
    }
}
