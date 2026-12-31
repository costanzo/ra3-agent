pub(crate) mod control;

use crate::{
    api::{sound, telemetry::*},
    commands::Reason,
};
use axum::body::Bytes;
use std::{
    sync::{Arc, RwLock},
    time::{Duration, Instant},
};
use time::OffsetDateTime;
use tokio::sync::watch;
use uuid::Uuid;

const STALE_AFTER: Duration = Duration::from_secs(7);

/// Wall and monotonic clocks for the same observation, before processing or publication.
#[derive(Clone, Copy)]
pub(crate) struct CaptureTime {
    pub instant: Instant,
    utc: OffsetDateTime,
}

impl CaptureTime {
    pub fn now() -> Self {
        Self {
            instant: Instant::now(),
            utc: OffsetDateTime::now_utc(),
        }
    }
}

#[derive(Debug)]
pub(crate) enum SnapshotError {
    MatchChanged,
    Unavailable,
}

struct Match {
    source_key: u64,
    local_player_id: u32,
    local_player_credits: Option<i32>,
    id: Uuid,
    lease: Option<control::Lease>,
    snapshot: Option<(Arc<Snapshot>, Instant)>,
    terrain: Option<Terrain>,
    map_preview: Option<Bytes>,
}

struct State {
    capture_health: Option<CaptureHealth>,
    source: Source,
    game_build: Option<String>,
    build_support: BuildSupport,
    game_phase: GamePhase,
    current_match: Option<Match>,
    sound: sound::Status,
}

pub struct GameState(RwLock<State>, watch::Sender<bool>);

/// A coherent reading of the public state. Keep terrain and the control lease private.
pub(crate) struct View {
    pub status: Status,
    pub sound: sound::Status,
    pub snapshot: Option<Arc<Snapshot>>,
    pub snapshot_reason: Option<MissingReason>,
    pub map_ready: bool,
    pub expires_at: Option<Instant>,
}

impl GameState {
    pub fn new(source: Source) -> Self {
        Self(
            RwLock::new(State {
                source,
                capture_health: None,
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
            }),
            watch::channel(false).0,
        )
    }

    pub(crate) fn changes(&self) -> watch::Receiver<bool> {
        self.1.subscribe()
    }

    // One signal per complete observation, never in the middle of a native poll.
    pub(crate) fn notify(&self) {
        self.1.send_modify(|_| {});
    }

    pub(crate) fn stop_events(&self) {
        self.1.send_replace(true);
    }

    pub fn sound(&self) -> sound::Status {
        self.0.read().expect("game state").sound
    }

    pub fn set_sound(&self, status: sound::Status) {
        self.0.write().expect("game state").sound = status;
    }

    pub fn set_build(&self, build: Option<String>, support: BuildSupport) {
        let mut state = self.0.write().expect("game state");
        state.capture_health = None;
        state.game_build = build;
        state.build_support = support;
        state.game_phase = GamePhase::Unknown;
        state.current_match = None;
    }

    #[cfg(any(windows, test))]
    pub fn disconnect(&self) {
        let mut state = self.0.write().expect("game state");
        state.capture_health = None;
        state.game_build = None;
        state.build_support = BuildSupport::Unknown;
        state.game_phase = GamePhase::WaitingForGame;
        state.current_match = None;
        state.sound = sound::Status::Unavailable {
            reason: sound::Unavailable::WaitingForGame,
        };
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
                lease: None,
                snapshot: None,
                terrain: (state.source == Source::Demo)
                    .then(|| crate::demo::capture::TERRAIN.clone()),
                map_preview: None,
            });
        } else if let Some(current) = state.current_match.as_mut() {
            current.local_player_credits = credits;
        }
    }

    #[cfg(any(windows, test))]
    pub(crate) fn needs_terrain(&self, source_key: u64) -> bool {
        self.0
            .read()
            .expect("game state")
            .current_match
            .as_ref()
            .is_some_and(|m| m.source_key == source_key && m.terrain.is_none())
    }

    #[cfg(any(windows, test))]
    pub(crate) fn set_match_terrain(
        &self,
        source_key: u64,
        mut terrain: ra3_agent_game::MapTerrain,
    ) {
        let mut state = self.0.write().expect("game state");
        if let Some(current) = state
            .current_match
            .as_mut()
            .filter(|m| m.source_key == source_key)
        {
            current.map_preview = terrain.preview.take().map(Bytes::from);
            current.terrain = Some(terrain.into());
            self.notify();
        }
    }

    pub(crate) fn match_map(&self) -> Option<MatchMap> {
        let state = self.0.read().expect("game state");
        let current = state.current_match.as_ref()?;
        Some(MatchMap {
            match_id: current.id,
            terrain: current.terrain.clone()?,
        })
    }

    pub(crate) fn map_preview(&self, match_id: Uuid) -> Option<Bytes> {
        let state = self.0.read().expect("game state");
        state
            .current_match
            .as_ref()
            .filter(|current| current.id == match_id)?
            .map_preview
            .clone()
    }

    #[cfg(test)]
    pub fn publish(&self, source_key: u64, telemetry: Telemetry) {
        self.publish_at(source_key, telemetry, CaptureTime::now());
    }

    #[cfg(any(windows, test))]
    pub(crate) fn publish_at(&self, source_key: u64, telemetry: Telemetry, captured: CaptureTime) {
        self.store_sample(source_key, telemetry, captured, |_, _, _| {});
    }

    pub(crate) fn publish_with(
        &self,
        source_key: u64,
        telemetry: Telemetry,
        prepare: impl FnOnce(Uuid, bool, &mut Telemetry),
    ) {
        self.store_sample(source_key, telemetry, CaptureTime::now(), prepare);
    }

    fn store_sample(
        &self,
        source_key: u64,
        mut telemetry: Telemetry,
        captured: CaptureTime,
        prepare: impl FnOnce(Uuid, bool, &mut Telemetry),
    ) {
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
        prepare(current.id, current.snapshot.is_some(), &mut telemetry);
        current.local_player_credits = telemetry.local.player.credits;
        current.snapshot = Some((
            Arc::new(Snapshot {
                match_id: current.id,
                sequence,
                captured_at: captured.utc,
                freshness: SnapshotState::Fresh,
                telemetry,
            }),
            captured.instant,
        ));
    }

    #[cfg(any(windows, test))]
    pub(crate) fn invalidate_snapshot(&self) {
        let mut state = self.0.write().expect("game state");
        if let Some((snapshot, _)) = state
            .current_match
            .as_mut()
            .and_then(|m| m.snapshot.as_mut())
            && snapshot.freshness != SnapshotState::Stale
        {
            Arc::make_mut(snapshot).freshness = SnapshotState::Stale;
        }
    }

    #[cfg(any(windows, test))]
    pub(crate) fn with_fresh_snapshot<T>(
        &self,
        match_id: Uuid,
        read: impl FnOnce(&Snapshot, Option<&Terrain>) -> T,
    ) -> Result<T, SnapshotError> {
        let state = self.0.read().expect("game state");
        let current = state
            .current_match
            .as_ref()
            .filter(|current| current.id == match_id)
            .ok_or(SnapshotError::MatchChanged)?;
        let (sample, accepted) = current
            .snapshot
            .as_ref()
            .ok_or(SnapshotError::Unavailable)?;
        if matches!(freshness(sample, *accepted), SnapshotState::Stale) {
            return Err(SnapshotError::Unavailable);
        }
        Ok(read(sample, current.terrain.as_ref()))
    }

    // A controller can be replaced while a Demo order waits for the simulation lock.
    // Check the lease and apply the mutation under the same state write lock.
    pub(crate) fn update_telemetry(
        &self,
        control: control::Control,
        apply: impl FnOnce(&mut Telemetry) -> Result<(), Reason>,
    ) -> Result<u64, Reason> {
        let mut state = self.0.write().expect("game state");
        let current = state
            .current_match
            .as_mut()
            .filter(|current| current.id == control.match_id)
            .ok_or(SnapshotError::MatchChanged)?;
        current.check_lease(control.lease_id)?;
        let (sample, accepted) = current
            .snapshot
            .as_mut()
            .ok_or(SnapshotError::Unavailable)?;
        if matches!(freshness(sample, *accepted), SnapshotState::Stale) {
            return Err(SnapshotError::Unavailable.into());
        }
        let sample = Arc::make_mut(sample);
        apply(&mut sample.telemetry)?;
        sample.sequence += 1;
        Ok(sample.sequence)
    }

    #[cfg(any(windows, test))]
    pub(crate) fn next_sequence(&self, match_id: Uuid) -> Result<u64, SnapshotError> {
        let state = self.0.read().expect("game state");
        let current = state
            .current_match
            .as_ref()
            .filter(|current| current.id == match_id)
            .ok_or(SnapshotError::MatchChanged)?;
        let (sample, _) = current
            .snapshot
            .as_ref()
            .ok_or(SnapshotError::Unavailable)?;
        Ok(sample.sequence + 1)
    }

    #[cfg(any(windows, test))]
    pub(crate) fn set_capture_health(&self, health: CaptureHealth) {
        self.0.write().expect("game state").capture_health = Some(health);
    }

    pub fn status(&self) -> Status {
        Self::read_status(&self.0.read().expect("game state"))
    }

    fn read_status(state: &State) -> Status {
        Status {
            capture_health: state.capture_health.clone(),
            source: state.source,
            game_build: state.game_build.clone(),
            build_support: state.build_support,
            game_phase: state.game_phase,
            snapshot_state: state
                .current_match
                .as_ref()
                .and_then(|m| m.snapshot.as_ref())
                .map_or(SnapshotState::Pending, |(sample, accepted)| {
                    freshness(sample, *accepted)
                }),
            match_id: state.current_match.as_ref().map(|m| m.id),
            local_player_id: state.current_match.as_ref().map(|m| m.local_player_id),
            local_player_credits: state
                .current_match
                .as_ref()
                .and_then(|m| m.local_player_credits),
        }
    }

    pub(crate) fn view(&self) -> View {
        let state = self.0.read().expect("game state");
        let status = Self::read_status(&state);
        let current = state.current_match.as_ref();
        let sample = current.and_then(|m| m.snapshot.as_ref());
        let expires_at = sample
            .filter(|_| status.snapshot_state == SnapshotState::Fresh)
            .map(|(_, accepted)| *accepted + STALE_AFTER);
        let snapshot_reason = (status.game_phase == GamePhase::InMatch && sample.is_none())
            .then(|| Self::missing_reason(&state));
        View {
            status,
            sound: state.sound,
            snapshot: sample.map(|(snapshot, _)| Arc::clone(snapshot)),
            snapshot_reason,
            map_ready: current.is_some_and(|m| m.terrain.is_some()),
            expires_at,
        }
    }

    #[cfg(any(windows, test))]
    pub fn match_id(&self) -> Option<Uuid> {
        self.0
            .read()
            .expect("game state")
            .current_match
            .as_ref()
            .map(|current| current.id)
    }

    pub fn snapshot(&self) -> Result<Snapshot, MissingReason> {
        let state = self.0.read().expect("game state");
        if let Some((snapshot, accepted)) = state
            .current_match
            .as_ref()
            .and_then(|m| m.snapshot.as_ref())
        {
            let mut snapshot = (**snapshot).clone();
            snapshot.freshness = freshness(&snapshot, *accepted);
            return Ok(snapshot);
        }
        Err(Self::missing_reason(&state))
    }

    fn missing_reason(state: &State) -> MissingReason {
        match (state.build_support, state.game_phase) {
            (_, GamePhase::WaitingForGame) => MissingReason::WaitingForGame,
            #[cfg(any(windows, test))]
            (BuildSupport::Unsupported, _) => MissingReason::UnsupportedBuild,
            (_, GamePhase::Unknown) => MissingReason::CaptureUnavailable,
            (_, GamePhase::InMatch) if state.source == Source::Native => {
                MissingReason::CaptureUnavailable
            }
            (_, GamePhase::InMatch) => MissingReason::WaitingForSample,
            _ => MissingReason::NotInMatch,
        }
    }
}

fn freshness(sample: &Snapshot, accepted: Instant) -> SnapshotState {
    if matches!(sample.freshness, SnapshotState::Stale) || accepted.elapsed() >= STALE_AFTER {
        SnapshotState::Stale
    } else {
        SnapshotState::Fresh
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Telemetry {
        Telemetry {
            local: PlayerTelemetry {
                player: Player {
                    color: None,
                    id: 0,
                    credits: None,
                    power: None,
                    protocol_points: None,
                    selectable_protocols: None,
                    protocols: None,
                    faction: None,
                },
                unit_count: 0,
                units: Vec::new(),
                unit_roster: None,
                building_count: 0,
                buildings: Vec::new(),
            },
            allies: Some(Vec::new()),
            enemies: Some(Vec::new()),
            map_building_count: 0,
            map_buildings: Vec::new(),
        }
    }

    #[tokio::test]
    async fn map_json_exposes_static_landmarks_only_for_the_active_match() {
        use axum::{Json, body::to_bytes, response::IntoResponse};
        use ra3_agent_game::{MapLandmarks, MapTerrain};

        let state = GameState::new(Source::Native);
        state.begin_match(1, 2, None);
        let terrain = || MapTerrain {
            name: "sample".into(),
            width: 100,
            height: 100,
            step: 100,
            columns: 2,
            rows: 2,
            water_height: None,
            elevations: vec![10.; 4],
            preview: None,
            landmarks: Some(MapLandmarks {
                starts: vec![(1, [30., 40.])],
                ore_nodes: vec![([55., 60.], -0.5)],
            }),
        };
        state.set_match_terrain(1, terrain());
        let body = Json(state.match_map().unwrap()).into_response().into_body();
        let bytes = to_bytes(body, 4096).await.unwrap();
        let json = std::str::from_utf8(&bytes).unwrap();
        assert!(json.contains(r#""starts":[{"slot":1,"x":30.0,"y":40.0}]"#));
        assert!(json.contains(r#""oreNodes":[{"x":55.0,"y":60.0,"angle":-0.5}]"#));
        state.begin_match(2, 2, None);
        state.set_match_terrain(1, terrain());
        assert!(state.match_map().is_none());
    }

    #[test]
    fn slow_publication_does_not_refresh_old_observations() {
        let state = GameState::new(Source::Native);
        state.begin_match(1, 0, None);
        let mut captured = CaptureTime::now();
        captured.instant -= STALE_AFTER;
        captured.utc -= STALE_AFTER;
        state.publish_at(1, sample(), captured);
        let snapshot = state.snapshot().ok().unwrap();
        assert_eq!(snapshot.captured_at, captured.utc);
        assert!(matches!(snapshot.freshness, SnapshotState::Stale));
        assert!(matches!(
            state.with_fresh_snapshot(snapshot.match_id, |_, _| ()),
            Err(SnapshotError::Unavailable)
        ));
    }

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

        let telemetry = sample();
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

    #[test]
    fn camera_requires_fresh_terrain_from_the_requested_match_and_bounded_xy() {
        use crate::{
            api::{control::CameraFocus, unit_command::MoveTarget},
            commands::{Reason, validation::validate_camera},
        };
        let state = GameState::new(Source::Native);
        state.begin_match(1, 2, None);
        let match_id = state.match_id().unwrap();
        let validate = |x, y| {
            validate_camera(
                &state,
                CameraFocus {
                    match_id,
                    target: MoveTarget { x, y },
                },
            )
        };
        state.publish(1, sample());
        assert!(matches!(validate(1., 1.), Err(Reason::SnapshotUnavailable)));
        state.set_match_terrain(
            1,
            ra3_agent_game::MapTerrain {
                name: "sample".into(),
                width: 100,
                height: 80,
                step: 100,
                columns: 2,
                rows: 2,
                water_height: Some(3.),
                elevations: vec![0.; 4],
                preview: None,
                landmarks: None,
            },
        );
        validate(0., 0.).unwrap();
        validate(100., 80.).unwrap();
        for (x, y) in [
            (-1., 0.),
            (101., 0.),
            (0., 81.),
            (f32::NAN, 3.),
            (1., f32::INFINITY),
        ] {
            assert!(matches!(validate(x, y), Err(Reason::InvalidPoint)));
        }
        assert_eq!(state.snapshot().ok().unwrap().sequence, 1);
        state.invalidate_snapshot();
        assert!(matches!(validate(1., 1.), Err(Reason::SnapshotUnavailable)));
        state.begin_match(2, 2, None);
        assert!(matches!(validate(1., 1.), Err(Reason::MatchChanged)));
        state.disconnect();
        assert!(matches!(validate(1., 1.), Err(Reason::MatchChanged)));
    }

    #[test]
    fn unresponsive_game_invalidates_commands_without_ending_the_match() {
        let state = GameState::new(Source::Native);
        state.begin_match(1, 0, None);
        state.publish(1, sample());
        let id = state.status().match_id.unwrap();
        let control = state
            .change_control(control::Change::Acquire { match_id: id })
            .unwrap()
            .unwrap();
        state.invalidate_snapshot();
        state.set_capture_health(CaptureHealth {
            pid: Some(17),
            capture: CaptureState::WindowUnresponsive,
            window: WindowState::Unresponsive,
            ..CaptureHealth::default()
        });
        assert_eq!(state.status().capture_health.unwrap().pid, Some(17));
        assert!(matches!(
            state.status().snapshot_state,
            SnapshotState::Stale
        ));
        assert!(
            matches!(state.snapshot(), Ok(s) if s.match_id == id && s.sequence == 1 && matches!(s.freshness, SnapshotState::Stale))
        );
        assert!(matches!(
            state.update_telemetry(control, |_| panic!("invalid input")),
            Err(Reason::SnapshotUnavailable)
        ));
        assert!(matches!(
            state.with_fresh_snapshot(id, |_, _| ()),
            Err(SnapshotError::Unavailable)
        ));
        state.publish(1, sample());
        assert!(
            matches!(state.snapshot(), Ok(s) if s.match_id == id && s.sequence == 2 && matches!(s.freshness, SnapshotState::Fresh))
        );
    }

    #[test]
    fn updating_a_snapshot_keeps_its_age_and_rejects_expired_or_previous_matches() {
        let state = GameState::new(Source::Demo);
        state.begin_match(1, 0, None);
        state.publish(1, sample());
        let match_id = state.status().match_id.unwrap();
        let control = state
            .change_control(control::Change::Acquire { match_id })
            .unwrap()
            .unwrap();
        let accepted = {
            let mut inner = state.0.write().unwrap();
            let (_, accepted) = inner
                .current_match
                .as_mut()
                .unwrap()
                .snapshot
                .as_mut()
                .unwrap();
            *accepted = Instant::now() - Duration::from_secs(1);
            *accepted
        };
        let sequence = state
            .update_telemetry(control, |sample| {
                sample.local.player.credits = Some(123);
                Ok(())
            })
            .unwrap();
        assert_eq!(sequence, 2);
        let current = state.snapshot().ok().unwrap();
        assert_eq!(current.telemetry.local.player.credits, Some(123));
        {
            let mut inner = state.0.write().unwrap();
            let (_, timestamp) = inner
                .current_match
                .as_mut()
                .unwrap()
                .snapshot
                .as_mut()
                .unwrap();
            assert_eq!(*timestamp, accepted);
            *timestamp = Instant::now() - STALE_AFTER;
        }
        assert!(matches!(
            state.update_telemetry(control, |_| {
                panic!("expired snapshot must not be modified")
            }),
            Err(Reason::SnapshotUnavailable)
        ));
        assert_eq!(state.snapshot().ok().unwrap().sequence, 2);
        state.begin_match(2, 0, None);
        assert!(matches!(
            state.update_telemetry(control, |_| {
                panic!("previous match must not be modified")
            }),
            Err(Reason::MatchChanged)
        ));
    }
}
