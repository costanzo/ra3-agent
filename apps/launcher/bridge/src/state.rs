use std::{
    sync::RwLock,
    time::{Duration, Instant},
};

use serde::Serialize;
use time::OffsetDateTime;
use uuid::Uuid;

const STALE_AFTER: Duration = Duration::from_secs(7);

#[derive(Clone, Copy, Serialize)]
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
    pub player: Player,
    pub unit_count: u32,
    pub units: Vec<Unit>,
}

#[derive(Clone, Serialize)]
pub struct Player {
    pub id: u32,
    pub credits: i32,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Unit {
    pub type_id: String,
    pub name: String,
    pub position: Position,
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
    id: Uuid,
    snapshot: Option<(Snapshot, Instant)>,
}

struct State {
    source: Source,
    game_build: Option<String>,
    build_support: BuildSupport,
    game_phase: GamePhase,
    current_match: Option<Match>,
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
        }))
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

    pub fn begin_match(&self, source_key: u64) {
        let mut state = self.0.write().expect("game state");
        state.game_phase = GamePhase::InMatch;
        if state
            .current_match
            .as_ref()
            .is_none_or(|m| m.source_key != source_key)
        {
            state.current_match = Some(Match {
                source_key,
                id: Uuid::new_v4(),
                snapshot: None,
            });
        }
    }

    pub fn publish(&self, telemetry: Telemetry) {
        let mut state = self.0.write().expect("game state");
        let Some(current) = state.current_match.as_mut() else {
            return;
        };
        let sequence = current
            .snapshot
            .as_ref()
            .map_or(1, |(sample, _)| sample.sequence + 1);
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
        }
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
