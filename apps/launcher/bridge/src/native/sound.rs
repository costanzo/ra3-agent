use crate::{
    api::sound::{self, Unavailable},
    commands::Reason,
    state::GameState,
};
use ra3_agent_game::{BuildSupport as GameBuildSupport, GameInspection, SoundOutput, SoundStatus};
use std::time::{Duration, Instant};
use uuid::Uuid;

const STABLE_INTERVAL: Duration = Duration::from_secs(1);

#[derive(Default)]
pub(super) struct NativeSound {
    id: Uuid,
    pending: Option<bool>,
    next_check: Option<Instant>,
}

impl NativeSound {
    pub(super) fn reset(&mut self) {
        self.id = Uuid::new_v4();
        self.pending = None;
        self.next_check = None;
    }

    fn can_defer(&self, current: sound::Status, now: Instant) -> bool {
        self.pending.is_none()
            && self.next_check.is_some_and(|deadline| now < deadline)
            && matches!(current, sound::Status::Ready { session_id, .. } if session_id == self.id)
    }

    fn schedule(&mut self, reading: SoundStatus, now: Instant) {
        // Foreground audio can still be fading even though it needs no gain correction.
        self.next_check = (reading.settled()
            && matches!(reading.output, SoundOutput::Muted | SoundOutput::Unmuted))
        .then_some(now + STABLE_INTERVAL);
    }

    pub(super) fn set(
        &mut self,
        state: &GameState,
        inspection: Option<&GameInspection>,
        settings: sound::Settings,
    ) -> Result<sound::Status, Reason> {
        if self.id != settings.session_id {
            return Err(Reason::SessionChanged);
        }
        let game = inspection.ok_or(Reason::SoundUnavailable)?;
        self.pending = Some(settings.background_enabled);
        self.next_check = None;
        let reading = game
            .set_background_sound(settings.background_enabled)
            .map_err(|error| {
                eprintln!("cannot change native RA3 sound: {error}");
                Reason::SoundWriteFailed
            })?
            .ok_or(Reason::SoundUnavailable)?;
        let status = sound::Status::native(self.id, reading);
        state.set_sound(status);
        Ok(status)
    }

    pub(super) fn refresh(&mut self, state: &GameState, inspection: Option<&GameInspection>) {
        let current = state.sound();
        let now = Instant::now();
        if inspection.is_some_and(|game| game.support == GameBuildSupport::Supported)
            && self.can_defer(current, now)
        {
            return;
        }
        self.next_check = None;
        let status = match inspection {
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
                    if let Some(enabled) = self.pending {
                        if reading.settled() || reading.background_enabled != enabled {
                            self.pending = None;
                        } else if matches!(
                            reading.output,
                            SoundOutput::Muted | SoundOutput::Unmuted
                        ) {
                            self.pending = None;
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
                    self.schedule(reading, now);
                    sound::Status::native(self.id, reading)
                }
                Ok(None) => sound::Status::Unavailable {
                    reason: Unavailable::AudioNotReady,
                },
                Err(_) => sound::Status::Unavailable {
                    reason: Unavailable::ReadFailed,
                },
            },
        };
        if status != current {
            state.set_sound(status);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stable_output_is_sampled_once_per_second_until_a_change_or_error() {
        let mut sound = NativeSound::default();
        let reading = SoundStatus {
            background_enabled: true,
            foreground: false,
            output: SoundOutput::Unmuted,
        };
        let ready = sound::Status::native(sound.id, reading);
        let start = Instant::now();
        let mut reads = 0;
        for tick in 0..30 {
            let now = start + Duration::from_millis(100 * tick);
            if !sound.can_defer(ready, now) {
                reads += 1;
                sound.schedule(reading, now);
            }
        }
        assert_eq!(reads, 3);
        let now = start + Duration::from_millis(2999);
        assert!(sound.can_defer(ready, now));
        let failed = sound::Status::Unavailable {
            reason: Unavailable::ReadFailed,
        };
        assert!(!sound.can_defer(failed, now));
        sound.pending = Some(false);
        assert!(!sound.can_defer(ready, now));
        sound.reset();
        assert!(!sound.can_defer(sound::Status::native(sound.id, reading), now));
    }

    #[test]
    fn fades_and_unsettled_background_output_keep_the_capture_cadence() {
        let mut sound = NativeSound::default();
        let now = Instant::now();
        for (foreground, output) in [
            (true, SoundOutput::FadingIn),
            (true, SoundOutput::FadingOut),
            (false, SoundOutput::FadingOut),
            (false, SoundOutput::Muted),
        ] {
            let reading = SoundStatus {
                background_enabled: true,
                foreground,
                output,
            };
            sound.schedule(reading, now);
            assert!(!sound.can_defer(sound::Status::native(sound.id, reading), now));
        }
    }
}
