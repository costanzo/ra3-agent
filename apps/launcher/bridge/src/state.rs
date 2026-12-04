use std::{
    sync::RwLock,
    time::{Duration, Instant},
};

use serde::Serialize;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::{
    demo_production::DemoProduction,
    demo_units::DemoUnits,
    orders::{Error, Receipt},
    production, sound, unit_command,
};

const STALE_AFTER: Duration = Duration::from_secs(7);

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    Native,
    Demo,
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GamePhase {
    WaitingForGame,
    Unknown,
    Menu,
    Loading,
    InMatch,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum BuildSupport {
    Unknown,
    Supported,
    #[cfg(windows)]
    Unsupported,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
enum SnapshotState {
    Pending,
    Fresh,
    Stale,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    source: Source,
    game_build: Option<String>,
    build_support: BuildSupport,
    game_phase: GamePhase,
    snapshot_state: SnapshotState,
    match_id: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    local_player_id: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    local_player_credits: Option<i32>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    match_id: Uuid,
    sequence: u64,
    #[serde(with = "time::serde::rfc3339")]
    captured_at: OffsetDateTime,
    freshness: SnapshotState,
    #[serde(flatten)]
    telemetry: Telemetry,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Telemetry {
    #[serde(flatten)]
    pub local: PlayerTelemetry,
    pub allies: Option<Vec<PlayerTelemetry>>,
    pub enemies: Option<Vec<EnemyTelemetry>>,
    pub map_building_count: u32,
    pub map_buildings: Vec<Building>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerTelemetry {
    pub player: Player,
    pub unit_count: u32,
    pub units: Vec<Unit>,
    pub building_count: u32,
    pub buildings: Vec<Building>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnemyTelemetry {
    pub player_id: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    pub unit_count: u32,
    pub units: Vec<Unit>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Player {
    pub id: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    pub credits: Option<i32>,
    pub power: Option<Power>,
    pub protocol_points: Option<u32>,
}

#[derive(Clone, Serialize)]
pub struct Power {
    pub generated: u32,
    pub consumed: u32,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Unit {
    #[serde(flatten)]
    pub object: WorldObject,
    pub weapon_mode: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub containment: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub local_visibility: Option<Visibility>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub native_id: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_id: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target_kind: Option<TargetUnitKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub native_control: Option<unit_command::NativeCapabilities>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub control: Option<unit_command::Capabilities>,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Visibility {
    Visible,
    Hidden,
    Unknown,
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TargetUnitKind {
    Infantry,
    Vehicle,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Building {
    #[serde(flatten)]
    pub object: WorldObject,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instance_id: Option<String>,
    pub production: Option<Vec<ProductionItem>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trainable: Option<Vec<production::TrainingOption>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub native_control: Option<BuildingControl>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildingControl {
    pub can_sell: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub repairing: Option<bool>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductionItem {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<Uuid>,
    pub type_id: String,
    pub name: Option<&'static str>,
    pub progress: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state: Option<production::QueueState>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorldObject {
    pub type_id: String,
    pub name: String,
    pub position: Position,
    pub health: Option<Health>,
}

#[derive(Clone, Serialize)]
pub struct Health {
    pub current: f32,
    pub max: f32,
}

#[derive(Clone, Serialize)]
pub struct Position {
    pub x: f64,
    pub y: f64,
    pub z: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
pub enum MissingReason {
    WaitingForGame,
    #[cfg(windows)]
    UnsupportedBuild,
    CaptureUnavailable,
    NotInMatch,
    WaitingForSample,
}

struct Match {
    source_key: u64,
    local_player_id: u32,
    local_player_credits: Option<i32>,
    id: Uuid,
    snapshot: Option<(Snapshot, Instant)>,
    demo: Option<DemoMatch>,
}

#[derive(Default)]
struct DemoMatch {
    production: DemoProduction,
    units: DemoUnits,
}

struct State {
    source: Source,
    game_build: Option<String>,
    build_support: BuildSupport,
    game_phase: GamePhase,
    current_match: Option<Match>,
    sound: sound::Status,
}

pub struct GameState(RwLock<State>);

impl GameState {
    pub fn new(source: Source) -> Self {
        Self(RwLock::new(State {
            source,
            game_build: None,
            build_support: BuildSupport::Unknown,
            game_phase: GamePhase::WaitingForGame,
            current_match: None,
            sound: match source {
                Source::Demo => sound::Status::demo(Uuid::new_v4(), false),
                Source::Native => sound::Status::Unavailable {
                    reason: if cfg!(windows) {
                        sound::Unavailable::WaitingForGame
                    } else {
                        sound::Unavailable::UnsupportedSource
                    },
                },
            },
        }))
    }

    pub fn sound(&self) -> sound::Status {
        self.0.read().expect("game state").sound
    }

    pub fn source(&self) -> Source {
        self.0.read().expect("game state").source
    }

    #[cfg(windows)]
    pub fn set_sound(&self, status: sound::Status) {
        self.0.write().expect("game state").sound = status;
    }

    pub fn set_demo_sound(
        &self,
        settings: sound::Settings,
    ) -> Option<Result<sound::Status, sound::Error>> {
        let mut state = self.0.write().expect("game state");
        if state.source != Source::Demo {
            return None;
        }
        let sound::Status::Ready { session_id, .. } = state.sound else {
            return Some(Err(sound::Error::Unavailable));
        };
        if session_id != settings.session_id {
            return Some(Err(sound::Error::SessionChanged));
        }
        state.sound = sound::Status::demo(session_id, settings.background_enabled);
        Some(Ok(state.sound))
    }

    pub fn set_build(&self, build: Option<String>, support: BuildSupport) {
        let mut state = self.0.write().expect("game state");
        state.game_build = build;
        state.build_support = support;
        state.game_phase = GamePhase::Unknown;
        state.current_match = None;
    }

    #[cfg(windows)]
    pub fn disconnect(&self) {
        let mut state = self.0.write().expect("game state");
        state.game_build = None;
        state.build_support = BuildSupport::Unknown;
        state.game_phase = GamePhase::WaitingForGame;
        state.current_match = None;
    }

    pub fn set_phase(&self, phase: GamePhase) {
        debug_assert!(phase != GamePhase::InMatch);
        let mut state = self.0.write().expect("game state");
        state.game_phase = phase;
        state.current_match = None;
    }

    pub fn begin_match(&self, source_key: u64, local_player_id: u32, credits: Option<i32>) {
        let mut state = self.0.write().expect("game state");
        state.game_phase = GamePhase::InMatch;
        if state
            .current_match
            .as_ref()
            .is_none_or(|m| m.source_key != source_key)
        {
            state.current_match = Some(Match {
                source_key,
                local_player_id,
                local_player_credits: credits,
                id: Uuid::new_v4(),
                snapshot: None,
                demo: (state.source == Source::Demo).then(DemoMatch::default),
            });
        } else if let Some(current) = state.current_match.as_mut() {
            current.local_player_credits = credits;
        }
    }

    pub fn publish(&self, source_key: u64, mut telemetry: Telemetry) {
        let mut state = self.0.write().expect("game state");
        let Some(current) = state
            .current_match
            .as_mut()
            .filter(|m| m.source_key == source_key)
        else {
            return;
        };
        let sequence = current
            .snapshot
            .as_ref()
            .map_or(1, |(sample, _)| sample.sequence + 1);
        if let Some(demo) = current.demo.as_mut() {
            demo.production
                .tick(&mut telemetry, current.snapshot.is_some());
            demo.units.apply(&mut telemetry.local.units);
            current.local_player_credits = telemetry.local.player.credits;
        }
        current.snapshot = Some((
            Snapshot {
                match_id: current.id,
                sequence,
                captured_at: OffsetDateTime::now_utc(),
                freshness: SnapshotState::Fresh,
                telemetry,
            },
            Instant::now(),
        ));
    }

    pub fn order_production(&self, order: production::Order) -> Result<Receipt, Error> {
        self.apply_demo_order(order.match_id, |demo, player| {
            let building = player
                .buildings
                .iter_mut()
                .find(|building| building.instance_id.as_deref() == Some(&order.building_id))
                .ok_or(Error::BuildingUnavailable)?;
            demo.production.order(building, order.action)
        })
    }

    #[cfg(windows)]
    pub fn prepare_native_production(
        &self,
        match_id: Uuid,
        building_id: &str,
        action: production::Action,
    ) -> Result<(u32, ra3_agent_game::ProductionOrder), crate::control::Reason> {
        use crate::control::Reason;
        use production::{Action, QueueState};
        use ra3_agent_game::ProductionOrder;

        let state = self.0.read().expect("game state");
        let current = state
            .current_match
            .as_ref()
            .filter(|current| current.id == match_id)
            .ok_or(Reason::MatchChanged)?;
        let (sample, accepted) = current
            .snapshot
            .as_ref()
            .ok_or(Reason::SnapshotUnavailable)?;
        if matches!(freshness(*accepted), SnapshotState::Stale) {
            return Err(Reason::SnapshotUnavailable);
        }
        let building = sample
            .telemetry
            .local
            .buildings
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
            .find(|option| {
                option.type_id == type_id && option.structure.unwrap_or(false) == structure
            })
            .ok_or(Reason::CommandRejected)?;
        let template_hash = option
            .type_id
            .strip_prefix("0x")
            .and_then(|hash| u32::from_str_radix(hash, 16).ok())
            .ok_or(Reason::CommandUnavailable)?;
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
            }
        } else {
            ProductionOrder::Queue {
                template_hash,
                batch,
            }
        };
        Ok((id, order))
    }

    pub fn next_production_snapshot(&self, match_id: Uuid) -> Result<Receipt, Error> {
        let state = self.0.read().expect("game state");
        let current = state
            .current_match
            .as_ref()
            .filter(|current| current.id == match_id)
            .ok_or(Error::MatchChanged)?;
        let (sample, _) = current
            .snapshot
            .as_ref()
            .ok_or(Error::SnapshotUnavailable)?;
        Ok(Receipt {
            sequence: sample.sequence + 1,
        })
    }

    pub fn order_unit(&self, order: unit_command::Order) -> Result<Receipt, Error> {
        self.apply_demo_order(order.match_id, |demo, player| {
            demo.units
                .order(&mut player.units, order.unit_id, order.action)
        })
    }

    fn apply_demo_order(
        &self,
        match_id: Uuid,
        apply: impl FnOnce(&mut DemoMatch, &mut PlayerTelemetry) -> Result<(), Error>,
    ) -> Result<Receipt, Error> {
        let mut state = self.0.write().expect("game state");
        if state.source != Source::Demo {
            return Err(Error::UnsupportedSource);
        }
        let current = state
            .current_match
            .as_mut()
            .filter(|current| current.id == match_id)
            .ok_or(Error::MatchChanged)?;
        let (sample, accepted) = current
            .snapshot
            .as_mut()
            .ok_or(Error::SnapshotUnavailable)?;
        if matches!(freshness(*accepted), SnapshotState::Stale) {
            return Err(Error::SnapshotUnavailable);
        }
        let demo = current.demo.as_mut().ok_or(Error::UnsupportedSource)?;
        apply(demo, &mut sample.telemetry.local)?;
        sample.sequence += 1;
        Ok(Receipt {
            sequence: sample.sequence,
        })
    }

    pub fn status(&self) -> Status {
        let state = self.0.read().expect("game state");
        Status {
            source: state.source,
            game_build: state.game_build.clone(),
            build_support: state.build_support,
            game_phase: state.game_phase,
            snapshot_state: state
                .current_match
                .as_ref()
                .and_then(|m| m.snapshot.as_ref())
                .map_or(SnapshotState::Pending, |(_, accepted)| freshness(*accepted)),
            match_id: state.current_match.as_ref().map(|m| m.id),
            local_player_id: state.current_match.as_ref().map(|m| m.local_player_id),
            local_player_credits: state
                .current_match
                .as_ref()
                .and_then(|m| m.local_player_credits),
        }
    }

    #[cfg(windows)]
    pub fn match_id(&self) -> Option<Uuid> {
        self.0
            .read()
            .expect("game state")
            .current_match
            .as_ref()
            .map(|current| current.id)
    }

    #[cfg(windows)]
    pub fn validate_native_unit(
        &self,
        match_id: Uuid,
        unit_id: u32,
        order: &ra3_agent_game::UnitOrder,
    ) -> Result<(), crate::control::Reason> {
        use crate::control::Reason;

        let state = self.0.read().expect("game state");
        let current = state
            .current_match
            .as_ref()
            .filter(|current| current.id == match_id)
            .ok_or(Reason::MatchChanged)?;
        let (sample, accepted) = current
            .snapshot
            .as_ref()
            .ok_or(Reason::SnapshotUnavailable)?;
        if matches!(freshness(*accepted), SnapshotState::Stale) {
            return Err(Reason::SnapshotUnavailable);
        }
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
        if let ra3_agent_game::UnitOrder::UseAbility { id, target } = order {
            use crate::unit_command::AbilityTargetKind;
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

    pub fn snapshot(&self) -> Result<Snapshot, MissingReason> {
        let state = self.0.read().expect("game state");
        if let Some((snapshot, accepted)) = state
            .current_match
            .as_ref()
            .and_then(|m| m.snapshot.as_ref())
        {
            let mut snapshot = snapshot.clone();
            snapshot.freshness = freshness(*accepted);
            return Ok(snapshot);
        }
        Err(match (state.build_support, state.game_phase) {
            (_, GamePhase::WaitingForGame) => MissingReason::WaitingForGame,
            #[cfg(windows)]
            (BuildSupport::Unsupported, _) => MissingReason::UnsupportedBuild,
            (_, GamePhase::Unknown) => MissingReason::CaptureUnavailable,
            (_, GamePhase::InMatch) if state.source == Source::Native => {
                MissingReason::CaptureUnavailable
            }
            (_, GamePhase::InMatch) => MissingReason::WaitingForSample,
            _ => MissingReason::NotInMatch,
        })
    }
}

fn freshness(accepted: Instant) -> SnapshotState {
    if accepted.elapsed() >= STALE_AFTER {
        SnapshotState::Stale
    } else {
        SnapshotState::Fresh
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_match_detection_does_not_make_a_snapshot_available() {
        let state = GameState::new(Source::Native);
        state.begin_match(1, 0, None);
        let status = state.status();
        let first_match_id = status.match_id.expect("active match");
        assert_eq!(status.local_player_id, Some(0));
        assert!(matches!(
            state.snapshot(),
            Err(MissingReason::CaptureUnavailable)
        ));
        state.begin_match(1, 0, None);
        assert_eq!(state.status().match_id, Some(first_match_id));

        let telemetry = Telemetry {
            local: PlayerTelemetry {
                player: Player {
                    color: None,
                    id: 0,
                    credits: None,
                    power: None,
                    protocol_points: None,
                },
                unit_count: 0,
                units: Vec::new(),
                building_count: 0,
                buildings: Vec::new(),
            },
            allies: Some(Vec::new()),
            enemies: Some(Vec::new()),
            map_building_count: 0,
            map_buildings: Vec::new(),
        };
        state.publish(1, telemetry.clone());
        assert!(
            matches!(state.snapshot(), Ok(snapshot) if snapshot.match_id == first_match_id && snapshot.telemetry.local.player.credits.is_none())
        );

        state.set_phase(GamePhase::Menu);
        let status = state.status();
        assert!(status.match_id.is_none());
        assert!(status.local_player_id.is_none());
        assert!(matches!(state.snapshot(), Err(MissingReason::NotInMatch)));

        state.begin_match(2, 0, None);
        assert_ne!(state.status().match_id, Some(first_match_id));
        state.publish(1, telemetry);
        assert!(matches!(
            state.snapshot(),
            Err(MissingReason::CaptureUnavailable)
        ));
    }
}
