use std::{io, sync::Arc, time::Instant};

use ra3_agent_game::{
    BuildSupport as GameBuildSupport, DetectedGame, GameInspection, LocalMatch, MatchUnits,
    Observation, find_game,
};
use tokio::{
    sync::mpsc,
    task::spawn_blocking,
    time::{MissedTickBehavior, interval},
};

use super::{
    mapping::{building, player_telemetry, rgb_hex, unit_telemetry},
    sound::NativeSound,
    visibility::EnemyVisibility,
};
use crate::{
    api::{
        sound::{self, Unavailable},
        telemetry::{
            BuildSupport, EnemyTelemetry, GamePhase, Player, Power, Telemetry, Visibility,
        },
    },
    commands::{Failure, Input, InputRequest, Reason, Request, validation},
    runtime::CAPTURE_INTERVAL,
    state::GameState,
};

pub async fn run(state: Arc<GameState>, mut requests: mpsc::Receiver<Request>) {
    let mut clock = interval(CAPTURE_INTERVAL);
    clock.set_missed_tick_behavior(MissedTickBehavior::Skip);

    let mut capture = NativeRuntime::default();
    loop {
        let request = tokio::select! {
            request = requests.recv(), if !requests.is_closed() => request,
            _ = clock.tick() => None,
        };
        let state = Arc::clone(&state);
        capture = spawn_blocking(move || {
            match request {
                Some(Request::Input(request)) => capture.control(state, request),
                Some(Request::Sound { settings, reply }) => {
                    if !reply.is_closed() {
                        let _ = reply.send(capture.sound.set(
                            &state,
                            capture.inspection.as_ref(),
                            settings,
                        ));
                    }
                }
                None => capture.poll(&state),
            }
            capture
        })
        .await
        .expect("native RA3 capture worker");
    }
}

#[derive(Default)]
struct NativeRuntime {
    observed_process: Option<DetectedGame>,
    inspection: Option<GameInspection>,
    current_match: Option<LocalMatch>,
    match_sequence: u64,
    reported_observation_error: bool,
    reported_unit_error: bool,
    enemy_visibility: EnemyVisibility,
    sound: NativeSound,
}

impl NativeRuntime {
    fn control(&self, state: Arc<GameState>, request: InputRequest) {
        let InputRequest {
            match_id,
            input,
            reply,
            _permit,
        } = request;
        if reply.is_closed() {
            return;
        }
        let Some((game, current)) = self
            .inspection
            .as_ref()
            .zip(self.current_match.as_ref())
            .filter(|_| state.match_id() == Some(match_id))
        else {
            let _ = reply.send(Err(Failure::new(Reason::MatchChanged)));
            return;
        };
        if game.window_unresponsive() {
            state.invalidate_snapshot();
            let _ = reply.send(Err(Failure::new(Reason::SnapshotUnavailable)));
            return;
        }
        match input {
            Input::Hud(action) => {
                let order = match validation::prepare_hud(&state, match_id, action) {
                    Ok(order) => order,
                    Err(reason) => {
                        let _ = reply.send(Err(Failure::new(reason)));
                        return;
                    }
                };
                let game = game.clone();
                let current = current.clone();
                spawn_blocking(move || {
                    let _permit = _permit;
                    let active = || !reply.is_closed() && state.match_id() == Some(match_id);
                    let result = match order {
                        validation::PreparedHud::Clicks(clicks) => {
                            game.send_hud_clicks(&current, &clicks, active)
                        }
                        validation::PreparedHud::Unload(id) => game.order_unit(
                            &current,
                            id,
                            ra3_agent_game::UnitOrder::UseAbility {
                                id: "unload".into(),
                                target: ra3_agent_game::AbilityTarget::None,
                            },
                            active,
                        ),
                    };
                    let _ = reply.send(result.map_err(Failure::from));
                });
            }
            Input::Clicks(clicks) => {
                let _ = reply.send(game.send_clicks(current, &clicks).map_err(Failure::from));
            }
            Input::Unit { unit_id, order } => {
                if let Err(reason) = validation::validate_unit(&state, match_id, unit_id, &order) {
                    let _ = reply.send(Err(Failure::new(reason)));
                    return;
                }
                let game = game.clone();
                let current = current.clone();
                // Keep sampling the match while the game processes the order.
                spawn_blocking(move || {
                    let _permit = _permit;
                    let result = game
                        .order_unit(&current, unit_id, order, || {
                            !reply.is_closed() && state.match_id() == Some(match_id)
                        })
                        .map_err(Failure::from);
                    let _ = reply.send(result);
                });
            }
            Input::Production {
                building_id,
                action,
            } => {
                let (building_id, order) =
                    match validation::prepare_production(&state, match_id, &building_id, action) {
                        Ok(order) => order,
                        Err(reason) => {
                            let _ = reply.send(Err(Failure::new(reason)));
                            return;
                        }
                    };
                let game = game.clone();
                let current = current.clone();
                spawn_blocking(move || {
                    let _permit = _permit;
                    let result = game
                        .order_production(&current, building_id, order, || {
                            !reply.is_closed() && state.match_id() == Some(match_id)
                        })
                        .map_err(Failure::from);
                    let _ = reply.send(result);
                });
            }
        }
    }

    fn poll(&mut self, state: &GameState) {
        match self.observe(state) {
            Ok(Some(Observation::InMatch {
                player: current,
                color,
                faction,
                credits,
                power,
                protocol_points,
                protocols,
                units,
            })) => {
                let player_id = current.player_id;
                let new_match = self.current_match.as_ref() != Some(&current);
                if new_match {
                    self.reset_match();
                    self.match_sequence += 1;
                }
                state.begin_match(self.match_sequence, player_id, credits);
                if new_match {
                    if let Some(game) = &self.inspection {
                        match game.map_terrain(&current) {
                            Ok(terrain) => state.set_match_terrain(self.match_sequence, terrain),
                            Err(error) => eprintln!("cannot read native RA3 terrain: {error}"),
                        }
                    }
                    self.current_match = Some(current);
                }
                if let Some(sample) = units {
                    self.publish_units(
                        state,
                        Player {
                            id: player_id,
                            color: rgb_hex(color),
                            faction: faction.map(Into::into),
                            credits,
                            power: power.map(Power::from),
                            protocol_points,
                            protocols: protocols
                                .map(|items| items.into_iter().map(Into::into).collect()),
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

    fn publish_units(&mut self, state: &GameState, player: Player, result: io::Result<MatchUnits>) {
        let mut sample = match result {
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
        self.enemy_visibility.update(
            sample.enemies.as_deref_mut().unwrap_or_default(),
            Instant::now(),
        );
        state.publish(
            self.match_sequence,
            Telemetry {
                local: player_telemetry(player, sample.local, true),
                allies: sample.allies.map(|allies| {
                    allies
                        .into_iter()
                        .map(|ally| {
                            player_telemetry(
                                Player {
                                    id: ally.id,
                                    color: rgb_hex(ally.color),
                                    faction: ally.faction.map(Into::into),
                                    credits: ally.credits,
                                    power: ally.power.map(Power::from),
                                    protocol_points: ally.protocol_points,
                                    protocols: ally
                                        .protocols
                                        .map(|items| items.into_iter().map(Into::into).collect()),
                                },
                                ally.units,
                                false,
                            )
                        })
                        .collect()
                }),
                enemies: sample.enemies.map(|enemies| {
                    enemies
                        .into_iter()
                        .map(|enemy| EnemyTelemetry {
                            player_id: enemy.id,
                            color: rgb_hex(enemy.color),
                            faction: enemy.faction.map(Into::into),
                            unit_count: enemy.unit_count,
                            units: enemy
                                .units
                                .into_iter()
                                .map(|unit| {
                                    let visibility = unit
                                        .local_visibility
                                        .map(Visibility::from)
                                        .unwrap_or(Visibility::Unknown);
                                    unit_telemetry(unit, false, Some(visibility))
                                })
                                .collect(),
                            building_count: enemy.structures.count,
                            buildings: enemy
                                .structures
                                .buildings
                                .into_iter()
                                .map(building)
                                .collect(),
                        })
                        .collect()
                }),
                map_building_count: sample.map_structures.count,
                navigation_grid: None,
                map_buildings: sample
                    .map_structures
                    .buildings
                    .into_iter()
                    .map(building)
                    .collect(),
            },
        );
    }

    fn observe(&mut self, state: &GameState) -> io::Result<Option<Observation>> {
        let game = find_game().inspect_err(|_| {
            state.set_sound(sound::Status::Unavailable {
                reason: Unavailable::ReadFailed,
            });
        })?;
        if self.observed_process != game {
            self.reset_match();
            self.observed_process = None;
            self.inspection = None;
            self.sound.reset();
            match game.as_ref() {
                Some(game) => {
                    state.set_build(None, BuildSupport::Unknown);
                    state.set_sound(sound::Status::Unavailable {
                        reason: Unavailable::AudioNotReady,
                    });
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

        self.sound.refresh(state, self.inspection.as_ref());
        match self.inspection.as_ref() {
            Some(game) if game.window_unresponsive() => {
                // A hung game can still yield readable data. Preserve the match
                // identity but do not refresh its timestamps or advance the sequence.
                state.invalidate_snapshot();
                Ok(None)
            }
            Some(game) => game.observe_match(true),
            None => Ok(None),
        }
    }

    fn reset_match(&mut self) {
        self.current_match = None;
        self.reported_unit_error = false;
        self.enemy_visibility = EnemyVisibility::default();
    }
}
