use std::{
    io,
    sync::Arc,
    time::{Duration, Instant},
};

use ra3_agent_game::{
    BuildSupport as GameBuildSupport, DetectedGame, GameInspection, WindowHealth, find_game,
};
use tokio::{
    sync::mpsc,
    task::spawn_blocking,
    time::{MissedTickBehavior, interval},
};

use super::{capture::MatchCapture, control, session::Session, sound::NativeSound, terrain};
use crate::{
    api::{
        sound::{self, Unavailable},
        telemetry::{CaptureState, GamePhase, WindowState},
    },
    commands::Request,
    runtime::CAPTURE_INTERVAL,
    state::{CaptureTime, GameState},
};

pub async fn run(state: Arc<GameState>, mut requests: mpsc::Receiver<Request>) {
    let mut clock = interval(CAPTURE_INTERVAL);
    clock.set_missed_tick_behavior(MissedTickBehavior::Skip);
    let mut runtime = NativeRuntime::default();
    loop {
        let request = tokio::select! {
            request = requests.recv(), if !requests.is_closed() => request,
            _ = clock.tick() => None,
        };
        let state = Arc::clone(&state);
        runtime = spawn_blocking(move || {
            match request {
                Some(request) => control::dispatch(
                    Arc::clone(&state),
                    runtime.session.inspection.as_ref(),
                    runtime.capture.current.as_ref(),
                    &mut runtime.sound,
                    request,
                ),
                None => runtime.poll(&state),
            }
            state.notify();
            runtime
        })
        .await
        .expect("native RA3 capture worker");
    }
}

#[derive(Default)]
struct NativeRuntime {
    session: Session<DetectedGame, GameInspection>,
    capture: MatchCapture,
    sound: NativeSound,
    reported_observation_error: bool,
    last_metrics: Option<Instant>,
    next_search: Option<Instant>,
}

impl NativeRuntime {
    fn poll(&mut self, state: &Arc<GameState>) {
        let started = Instant::now();
        self.session.health.capture = CaptureState::Unavailable;
        match self.poll_session(state) {
            Ok(()) => self.reported_observation_error = false,
            Err(error) => {
                self.session.health.capture = CaptureState::ReadFailed;
                if self
                    .session
                    .inspection
                    .as_ref()
                    .is_some_and(|game| game.support == GameBuildSupport::Supported)
                {
                    self.capture.reset();
                    state.set_phase(GamePhase::Unknown);
                }
                if !self.reported_observation_error {
                    eprintln!("cannot read native RA3 state: {error}");
                    self.reported_observation_error = true;
                }
            }
        }
        self.session.health.poll_ms = started.elapsed().as_millis() as u64;
        state.set_capture_health(self.session.health.clone());
    }

    fn detect_game(
        &mut self,
        state: &GameState,
        now: Instant,
        discover: impl FnOnce() -> io::Result<Option<DetectedGame>>,
    ) -> io::Result<()> {
        if self.next_search.is_some_and(|until| now < until)
            || self
                .session
                .inspection
                .as_ref()
                .is_some_and(GameInspection::capture_running)
        {
            return Ok(());
        }
        let game = discover().inspect_err(|_| {
            state.set_sound(sound::Status::Unavailable {
                reason: Unavailable::ReadFailed,
            });
        })?;
        // Only slow discovery while no game is running. Process exit still
        // invalidates the match on the next capture tick.
        self.next_search = game.is_none().then(|| now + Duration::from_millis(500));
        if self.session.detect(state, game, DetectedGame::pid) {
            self.capture.reset();
            self.sound.reset();
            self.last_metrics = None;
        }
        self.session.inspect_build(state)?;
        if let Some(inspection) = &mut self.session.inspection {
            inspection.prepare_capture();
        }
        Ok(())
    }

    fn poll_session(&mut self, state: &Arc<GameState>) -> io::Result<()> {
        self.detect_game(state, Instant::now(), find_game)?;
        self.sound.refresh(state, self.session.inspection.as_ref());
        if self.session.health.pid.is_some()
            && self
                .last_metrics
                .is_none_or(|last| last.elapsed().as_secs() >= 5)
        {
            self.session.sample_metrics();
            self.last_metrics = Some(Instant::now());
        }
        let Some(inspection) = self.session.inspection.as_ref() else {
            return Ok(());
        };
        let window = match inspection.window_health() {
            WindowHealth::Unknown => WindowState::Unknown,
            WindowHealth::NoVisibleWindow => WindowState::NoVisibleWindow,
            WindowHealth::Responsive => WindowState::Responsive,
            WindowHealth::Unresponsive => WindowState::Unresponsive,
        };
        self.session.health.window = window;
        if matches!(window, WindowState::Unresponsive) {
            // A hung game may still yield readable data. Keep the match and invalidate its sample.
            self.session.health.capture = CaptureState::WindowUnresponsive;
            state.invalidate_snapshot();
            return Ok(());
        }
        let captured = CaptureTime::now();
        if let Some(observation) = inspection.observe_match()? {
            self.session.health.capture =
                self.capture
                    .apply(state, observation, captured, |key, current| {
                        let game = inspection.clone();
                        let map = current.clone();
                        tokio::spawn(terrain::load(Arc::clone(state), key, move || {
                            game.map_terrain(&map)
                        }));
                    });
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::telemetry::Source;

    #[test]
    fn waiting_for_game_scans_twice_per_second_but_errors_retry_next_tick() {
        let state = GameState::new(Source::Native);
        let mut runtime = NativeRuntime::default();
        let start = Instant::now();
        let mut checks = Vec::new();
        for tick in 0..10u32 {
            runtime
                .detect_game(&state, start + CAPTURE_INTERVAL * tick, || {
                    checks.push(tick);
                    Ok(None)
                })
                .unwrap();
        }
        assert_eq!(checks, [0, 5]);
        assert!(state.status().game_phase == GamePhase::WaitingForGame);
        let now = start + Duration::from_secs(1);
        assert!(
            runtime
                .detect_game(&state, now, || Err(io::ErrorKind::Interrupted.into()))
                .is_err()
        );
        runtime
            .detect_game(&state, now + CAPTURE_INTERVAL, || {
                checks.push(11);
                Ok(None)
            })
            .unwrap();
        assert_eq!(checks, [0, 5, 11]);
    }
}
