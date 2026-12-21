use crate::{
    api::sound::{self, Unavailable},
    commands::Reason,
    state::GameState,
};
use ra3_agent_game::{BuildSupport as GameBuildSupport, GameInspection, SoundOutput};
use uuid::Uuid;

#[derive(Default)]
pub(super) struct NativeSound {
    id: Uuid,
    pending: Option<bool>,
}

impl NativeSound {
    pub(super) fn reset(&mut self) {
        self.id = Uuid::new_v4();
        self.pending = None;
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
        state.set_sound(status);
    }
}
