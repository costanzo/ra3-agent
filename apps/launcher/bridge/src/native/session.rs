//! Track the detected process independently of whether its build could be read.
use crate::{
    api::{
        sound,
        telemetry::{BuildSupport, CaptureHealth},
    },
    state::GameState,
};
use std::io;

pub(super) struct Session<P, I> {
    process: Option<P>,
    pub inspection: Option<I>,
    pub health: CaptureHealth,
}

impl<P, I> Default for Session<P, I> {
    fn default() -> Self {
        Self {
            process: None,
            inspection: None,
            health: CaptureHealth::default(),
        }
    }
}

impl<P: PartialEq, I> Session<P, I> {
    /// Commit identity before the fallible inspection. An exit following an
    /// inspection failure must still count as a process change.
    pub fn detect(&mut self, state: &GameState, next: Option<P>, pid: fn(&P) -> u32) -> bool {
        if self.process == next {
            return false;
        }
        self.health = CaptureHealth {
            pid: next.as_ref().map(pid),
            ..Default::default()
        };
        self.process = next;
        self.inspection = None;
        if self.process.is_some() {
            state.set_build(None, BuildSupport::Unknown);
            state.set_sound(sound::Status::Unavailable {
                reason: sound::Unavailable::AudioNotReady,
            });
        } else {
            state.disconnect();
        }
        true
    }

    pub fn inspect(&mut self, check: impl FnOnce(&P) -> io::Result<I>) -> io::Result<()> {
        if self.inspection.is_none()
            && let Some(process) = &self.process
        {
            self.inspection = Some(check(process)?);
        }
        Ok(())
    }
}

#[cfg(windows)]
impl Session<ra3_agent_game::DetectedGame, ra3_agent_game::GameInspection> {
    pub fn inspect_build(&mut self, state: &GameState) -> io::Result<()> {
        use ra3_agent_game::BuildSupport as Support;
        self.inspect(|process| {
            let game = process.inspect()?;
            let support = match game.support {
                Support::Unknown => BuildSupport::Unknown,
                Support::Supported => BuildSupport::Supported,
                Support::Unsupported => BuildSupport::Unsupported,
            };
            state.set_build(game.fingerprint.clone(), support);
            Ok(game)
        })
    }

    pub fn sample_metrics(&mut self) {
        let metrics = self
            .process
            .as_ref()
            .and_then(|process| process.metrics().ok());
        self.health.metrics_at_ms = metrics.as_ref().and_then(|_| {
            u64::try_from(time::OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000).ok()
        });
        self.health.cpu_time_ms = metrics.as_ref().and_then(|m| m.cpu_time_ms);
        self.health.working_set_bytes = metrics.and_then(|m| m.working_set_bytes);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::telemetry::{GamePhase, Source};

    #[test]
    fn exit_after_failed_inspection_clears_process_and_sound() {
        let state = GameState::new(Source::Native);
        let mut session = Session::<u32, ()>::default();
        assert!(session.detect(&state, Some(42), |pid| *pid));
        assert!(
            session
                .inspect(|_| Err(io::ErrorKind::PermissionDenied.into()))
                .is_err()
        );
        assert!(session.inspection.is_none());
        state.set_capture_health(session.health.clone());
        assert_eq!(state.status().capture_health.unwrap().pid, Some(42));
        assert!(session.detect(&state, None, |pid| *pid));
        state.set_capture_health(session.health.clone());
        assert!(state.status().game_phase == GamePhase::WaitingForGame);
        assert_eq!(state.status().capture_health.unwrap().pid, None);
        assert!(matches!(
            state.sound(),
            sound::Status::Unavailable {
                reason: sound::Unavailable::WaitingForGame
            }
        ));
    }

    #[test]
    fn retry_same_process_then_replace_it_even_if_the_pid_is_reused() {
        let state = GameState::new(Source::Native);
        let mut session = Session::<(u32, u64), u64>::default();
        let pid = |process: &(u32, u64)| process.0;
        assert!(session.detect(&state, Some((42, 1)), pid));
        assert!(
            session
                .inspect(|_| Err(io::ErrorKind::Interrupted.into()))
                .is_err()
        );
        assert!(!session.detect(&state, Some((42, 1)), pid));
        session.inspect(|game| Ok(game.1)).unwrap();
        session
            .inspect(|_| panic!("should reuse the checked build"))
            .unwrap();
        assert_eq!(session.inspection.as_ref(), Some(&1));
        state.begin_match(1, 0, None);
        session.health.cpu_time_ms = Some(10);
        assert!(session.detect(&state, Some((42, 2)), pid));
        assert!(state.match_id().is_none());
        assert!(session.inspection.is_none());
        assert!(session.health.cpu_time_ms.is_none());
        session.inspect(|game| Ok(game.1)).unwrap();
        assert_eq!(session.inspection.as_ref(), Some(&2));
    }
}
