use std::{io, sync::Arc, time::Instant};

use ra3_agent_game::{
    BuildSupport as GameBuildSupport, DetectedGame, GameInspection, LocalMatch, MatchUnits,
    Observation, WindowHealth, find_game,
};
use tokio::{
    sync::mpsc,
    task::spawn_blocking,
    time::{MissedTickBehavior, interval},
};
use uuid::Uuid;

use super::{
    mapping::{building, player_telemetry, rgb_hex, unit_telemetry},
    sound::NativeSound,
    visibility::EnemyVisibility,
};
use crate::{
    api::{
        sound::{self, Unavailable},
        telemetry::{
            BuildSupport, CaptureHealth, CaptureState, EnemyTelemetry, GamePhase, Player, Power,
            Telemetry, Visibility, WindowState,
        },
    },
    commands::{CameraRequest, Failure, Input, InputRequest, Reason, Request, validation},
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
                Some(Request::Camera(request)) => capture.focus_camera(state, request),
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
    health: CaptureHealth,
    last_metrics: Option<Instant>,
}

impl NativeRuntime {
    fn active_game(
        &self,
        state: &GameState,
        match_id: Uuid,
    ) -> Result<(&GameInspection, &LocalMatch), Reason> {
        let (game, current) = self
            .inspection
            .as_ref()
            .zip(self.current_match.as_ref())
            .filter(|_| state.match_id() == Some(match_id))
            .ok_or(Reason::MatchChanged)?;
        if game.window_unresponsive() {
            state.invalidate_snapshot();
            return Err(Reason::SnapshotUnavailable);
        }
        Ok((game, current))
    }

    fn focus_camera(&self, state: Arc<GameState>, request: CameraRequest) {
        let CameraRequest {
            focus,
            reply,
            permit,
        } = request;
        if reply.is_closed() {
            return;
        }
        let (game, current) = match self.active_game(&state, focus.match_id) {
            Ok((game, current)) => (game.clone(), current.clone()),
            Err(reason) => {
                let _ = reply.send(Err(reason));
                return;
            }
        };
        spawn_blocking(move || {
            let _permit = permit;
            let validate = || validation::validate_camera(&state, focus);
            let result = validate().and_then(|()| {
                let active = || !reply.is_closed() && validate().is_ok();
                game.focus_camera(&current, focus.target.x, focus.target.y, active)?;
                validate()
            });
            let _ = reply.send(result);
        });
    }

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
        let (game, current) = match self.active_game(&state, match_id) {
            Ok(context) => context,
            Err(reason) => {
                let _ = reply.send(Err(Failure::new(reason)));
                return;
            }
        };
        match input {
            Input::Hud(action) => {
                let container = match validation::prepare_hud(&state, match_id, action) {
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
                    let result = game.order_unit(
                        &current,
                        container,
                        ra3_agent_game::UnitOrder::UseAbility {
                            id: "unload".into(),
                            target: ra3_agent_game::AbilityTarget::None,
                        },
                        active,
                    );
                    let _ = reply.send(result.map_err(Failure::from));
                });
            }
            Input::Unit { unit_id, mut order } => {
                if let Err(reason) =
                    validation::validate_unit(&state, match_id, unit_id, &mut order)
                {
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
        let started = Instant::now();
        self.health.capture = CaptureState::Unavailable;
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
                self.health.capture = CaptureState::ReadFailed;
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
        self.health.poll_ms = started.elapsed().as_millis() as u64;
        state.set_capture_health(self.health.clone());
    }

    fn publish_units(&mut self, state: &GameState, player: Player, result: io::Result<MatchUnits>) {
        let mut sample = match result {
            Ok(sample) => sample,
            Err(error) => {
                self.health.capture = CaptureState::ReadFailed;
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
            self.health = CaptureHealth {
                pid: game.as_ref().map(DetectedGame::pid),
                ..Default::default()
            };
            self.last_metrics = None;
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
        if let Some(game) = &self.observed_process
            && self
                .last_metrics
                .is_none_or(|last| last.elapsed().as_secs() >= 5)
        {
            let metrics = game.metrics().ok();
            self.health.metrics_at_ms = metrics.as_ref().and_then(|_| {
                u64::try_from(time::OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000)
                    .ok()
            });
            self.health.cpu_time_ms = metrics.as_ref().and_then(|m| m.cpu_time_ms);
            self.health.working_set_bytes = metrics.and_then(|m| m.working_set_bytes);
            self.last_metrics = Some(Instant::now());
        }
        let Some(inspection) = &self.inspection else {
            return Ok(None);
        };
        self.health.window = match inspection.window_health() {
            WindowHealth::Unknown => WindowState::Unknown,
            WindowHealth::NoVisibleWindow => WindowState::NoVisibleWindow,
            WindowHealth::Responsive => WindowState::Responsive,
            WindowHealth::Unresponsive => WindowState::Unresponsive,
        };
        if matches!(self.health.window, WindowState::Unresponsive) {
            // A hung game can still yield readable data. Preserve match identity and timestamps.
            self.health.capture = CaptureState::WindowUnresponsive;
            state.invalidate_snapshot();
            return Ok(None);
        }
        let result = inspection.observe_match(true)?;
        if result.is_some() {
            self.health.capture = CaptureState::Observed;
        }
        Ok(result)
    }

    fn reset_match(&mut self) {
        self.current_match = None;
        self.reported_unit_error = false;
        self.enemy_visibility = EnemyVisibility::default();
    }
}
