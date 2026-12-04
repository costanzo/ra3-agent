use std::{io, sync::Arc};

use ra3_agent_game::{
    BuildSupport as GameBuildSupport, DetectedGame, GameInspection, LocalMatch, MatchUnits,
    Observation, SoundOutput, UnitSnapshot, find_game,
};
use tokio::{
    sync::mpsc,
    task::spawn_blocking,
    time::{MissedTickBehavior, interval},
};
use uuid::Uuid;

use crate::{
    capture::CAPTURE_INTERVAL,
    control::{Failure, Input, InputRequest, Reason, Request},
    production::{QueueState, TrainingOption},
    sound::{self, Unavailable},
    state::{
        BuildSupport, Building, BuildingControl, EnemyTelemetry, GamePhase, GameState, Health,
        Player, PlayerTelemetry, Position, Power, ProductionItem, TargetUnitKind, Telemetry, Unit,
        Visibility, WorldObject,
    },
};

pub async fn run(state: Arc<GameState>, mut requests: mpsc::Receiver<Request>) {
    let mut clock = interval(CAPTURE_INTERVAL);
    clock.set_missed_tick_behavior(MissedTickBehavior::Skip);

    let mut capture = NativeCapture::default();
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
                        let _ = reply.send(capture.set_sound(&state, settings));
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
struct NativeCapture {
    observed_process: Option<DetectedGame>,
    inspection: Option<GameInspection>,
    current_match: Option<LocalMatch>,
    match_sequence: u64,
    reported_observation_error: bool,
    reported_unit_error: bool,
    sound_session: Uuid,
    pending_sound: Option<bool>,
}

impl NativeCapture {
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
        match input {
            Input::Clicks(clicks) => {
                let _ = reply.send(game.send_clicks(current, &clicks).map_err(Failure::from));
            }
            Input::Unit { unit_id, order } => {
                if let Err(reason) = state.validate_native_unit(match_id, unit_id, &order) {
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
                    match state.prepare_native_production(match_id, &building_id, action) {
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

    fn set_sound(
        &mut self,
        state: &GameState,
        settings: sound::Settings,
    ) -> Result<sound::Status, sound::Error> {
        if self.sound_session != settings.session_id {
            return Err(sound::Error::SessionChanged);
        }
        let game = self.inspection.as_ref().ok_or(sound::Error::Unavailable)?;
        self.pending_sound = Some(settings.background_enabled);
        let reading = game
            .set_background_sound(settings.background_enabled)
            .map_err(|error| {
                eprintln!("cannot change native RA3 sound: {error}");
                sound::Error::WriteFailed
            })?
            .ok_or(sound::Error::Unavailable)?;
        let status = sound::Status::native(self.sound_session, reading);
        state.set_sound(status);
        Ok(status)
    }

    fn refresh_sound(&mut self, state: &GameState) {
        let status = match &self.inspection {
            None => sound::Status::Unavailable {
                reason: Unavailable::WaitingForGame,
            },
            Some(game) if game.support == GameBuildSupport::Unsupported => {
                sound::Status::Unavailable {
                    reason: Unavailable::UnsupportedBuild,
                }
            }
            Some(game) => match game.sound() {
                Ok(Some(mut reading)) => {
                    if let Some(enabled) = self.pending_sound {
                        if reading.settled() || reading.background_enabled != enabled {
                            self.pending_sound = None;
                        } else if matches!(
                            reading.output,
                            SoundOutput::Muted | SoundOutput::Unmuted
                        ) {
                            self.pending_sound = None;
                            match game.set_background_sound(enabled) {
                                Ok(Some(updated)) => reading = updated,
                                Ok(None) => {
                                    state.set_sound(sound::Status::Unavailable {
                                        reason: Unavailable::AudioNotReady,
                                    });
                                    return;
                                }
                                Err(error) => {
                                    eprintln!("cannot finish native RA3 sound change: {error}")
                                }
                            }
                        }
                    }
                    sound::Status::native(self.sound_session, reading)
                }
                Ok(None) => sound::Status::Unavailable {
                    reason: Unavailable::AudioNotReady,
                },
                Err(_) => sound::Status::Unavailable {
                    reason: Unavailable::ReadFailed,
                },
            },
        };
        state.set_sound(status);
    }

    fn poll(&mut self, state: &GameState) {
        match self.observe(state) {
            Ok(Some(Observation::InMatch {
                player: current,
                color,
                credits,
                power,
                protocol_points,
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
                            color: rgb_hex(color),
                            credits,
                            power: power.map(Power::from),
                            protocol_points,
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
                                    credits: ally.credits,
                                    power: ally.power.map(Power::from),
                                    protocol_points: ally.protocol_points,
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
                            unit_count: enemy.unit_count,
                            // This build profile has no verified local-player visibility reader.
                            units: enemy
                                .units
                                .into_iter()
                                .map(|unit| unit_telemetry(unit, false, Some(Visibility::Unknown)))
                                .collect(),
                        })
                        .collect()
                }),
                map_building_count: sample.map_structures.count,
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
            self.sound_session = Uuid::new_v4();
            self.pending_sound = None;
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

        self.refresh_sound(state);
        match self.inspection.as_ref() {
            Some(game) => game.observe_match(true),
            None => Ok(None),
        }
    }

    fn reset_match(&mut self) {
        self.current_match = None;
        self.reported_unit_error = false;
    }
}

impl From<ra3_agent_game::Power> for Power {
    fn from(power: ra3_agent_game::Power) -> Self {
        Self {
            generated: power.generated,
            consumed: power.consumed,
        }
    }
}

fn rgb_hex(color: Option<u32>) -> Option<String> {
    color.map(|rgb| format!("#{rgb:06X}"))
}

fn player_telemetry(player: Player, sample: UnitSnapshot, local: bool) -> PlayerTelemetry {
    let units = sample
        .units
        .into_iter()
        .map(|unit| unit_telemetry(unit, local, None))
        .collect();
    PlayerTelemetry {
        player,
        unit_count: sample.unit_count,
        units,
        building_count: sample.structures.count,
        buildings: sample
            .structures
            .buildings
            .into_iter()
            .map(building)
            .collect(),
    }
}

fn unit_telemetry(
    unit: ra3_agent_game::Unit,
    local: bool,
    local_visibility: Option<Visibility>,
) -> Unit {
    let valid_id = unit.object_id != 0 && unit.object_id != u32::MAX;
    let target_kind = if valid_id && !matches!(local_visibility, Some(Visibility::Hidden)) {
        unit.target_kind.map(|kind| match kind {
            ra3_agent_game::TargetUnitKind::Infantry => TargetUnitKind::Infantry,
            ra3_agent_game::TargetUnitKind::Vehicle => TargetUnitKind::Vehicle,
        })
    } else {
        None
    };
    Unit {
        object: world_object(unit.object),
        weapon_mode: unit.weapon_mode,
        containment: unit.containment.map(|state| match state {
            ra3_agent_game::Containment::Transported => "transported",
            ra3_agent_game::Containment::Garrisoned => "garrisoned",
        }),
        local_visibility,
        native_id: (local && valid_id).then_some(unit.object_id),
        target_id: target_kind.map(|_| unit.object_id),
        target_kind,
        native_control: unit.native_control.map(Into::into),
        control: None,
    }
}

fn world_object(object: ra3_agent_game::WorldObject) -> WorldObject {
    let [x, y, z] = object.position.map(f64::from);
    WorldObject {
        type_id: format!("0x{:08X}", object.template_hash),
        name: object.name.into(),
        position: Position { x, y, z },
        health: object.health.map(|health| Health {
            current: health.current,
            max: health.max,
        }),
    }
}

fn building(building: ra3_agent_game::Building) -> Building {
    let trainable = (!building.options.is_empty()).then(|| {
        building
            .options
            .iter()
            .filter_map(|option| {
                Some(TrainingOption {
                    type_id: format!("0x{:08X}", option.template_hash).into(),
                    name: option.name()?,
                    cost: option.base_cost,
                    structure: option.structure.then_some(true),
                })
            })
            .collect()
    });
    Building {
        object: world_object(building.object),
        instance_id: (building.object_id != 0 && building.object_id != u32::MAX)
            .then(|| building.object_id.to_string()),
        trainable,
        native_control: building.control.map(|control| BuildingControl {
            can_sell: control.can_sell,
            repairing: control.repairing,
        }),
        production: building.production.map(|queue| {
            queue
                .into_iter()
                .map(|item| ProductionItem {
                    id: None,
                    type_id: format!("0x{:08X}", item.template_hash),
                    name: item.name,
                    progress: item.progress,
                    state: Some(if !item.active {
                        QueueState::Queued
                    } else if item.paused {
                        QueueState::Paused
                    } else if item.ready_to_place {
                        QueueState::ReadyToPlace
                    } else {
                        QueueState::Producing
                    }),
                })
                .collect()
        }),
    }
}
