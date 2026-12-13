use crate::{
    model::{Click, InputError, InputFailure, LocalMatch, MapTerrain, Observation, SoundStatus},
    platform::windows::{
        input,
        process::{DetectedGame, open_game, read_memory, write_memory, write_opcode},
    },
    profiles::steam_tuc_112::{
        build_info::{self, BuildSupport},
        commands, observation,
        sound::Sound,
        terrain,
    },
};
use std::io;
use windows_sys::Win32::System::Threading::{
    PROCESS_VM_OPERATION, PROCESS_VM_READ, PROCESS_VM_WRITE,
};

#[derive(Clone)]
pub struct GameInspection {
    pub fingerprint: Option<String>,
    pub support: BuildSupport,
    readable_game: Option<DetectedGame>,
}

impl DetectedGame {
    pub fn inspect(&self) -> io::Result<GameInspection> {
        let Some(path) = self.image.as_deref() else {
            return Ok(GameInspection {
                fingerprint: None,
                support: BuildSupport::Unknown,
                readable_game: None,
            });
        };
        let build = build_info::inspect(path, self.created_at.is_some())?;
        Ok(GameInspection {
            fingerprint: Some(build.fingerprint),
            support: build.support,
            readable_game: (build.support == BuildSupport::Supported).then(|| self.clone()),
        })
    }
}

impl GameInspection {
    pub fn window_unresponsive(&self) -> bool {
        matches!(self.window_health(), input::WindowHealth::Unresponsive)
    }

    pub fn window_health(&self) -> input::WindowHealth {
        self.readable_game
            .as_ref()
            .map_or(input::WindowHealth::Unknown, |game| {
                input::window_health(game.id)
            })
    }

    pub fn map_terrain(&self, current: &LocalMatch) -> io::Result<MapTerrain> {
        let image = self
            .readable_game
            .as_ref()
            .and_then(|game| game.image.as_deref())
            .ok_or(io::ErrorKind::NotFound)?;
        terrain::read(image, &current.map_path)
    }

    pub fn observe_match(&self, capture_units: bool) -> io::Result<Option<Observation>> {
        self.readable_game
            .as_ref()
            .map(|game| observe_match(game, capture_units))
            .transpose()
    }

    pub fn sound(&self) -> io::Result<Option<SoundStatus>> {
        let Some(game) = &self.readable_game else {
            return Ok(None);
        };
        let (process, base) = open_game(game, PROCESS_VM_READ)?;
        let read = |address, bytes: &mut [u8]| read_memory(&process, address, bytes);
        Ok(Sound::read(base, &read)?.map(|sound| sound.status))
    }

    pub fn set_background_sound(&self, enabled: bool) -> io::Result<Option<SoundStatus>> {
        let Some(game) = &self.readable_game else {
            return Ok(None);
        };
        let (process, base) = open_game(
            game,
            PROCESS_VM_READ | PROCESS_VM_WRITE | PROCESS_VM_OPERATION,
        )?;
        let read = |address, bytes: &mut [u8]| read_memory(&process, address, bytes);
        let Some(mut sound) = Sound::read(base, &read)? else {
            return Ok(None);
        };
        if sound.status.background_enabled != enabled {
            let (address, opcode) = Sound::patch(enabled, base);
            write_opcode(&process, address, opcode)?;
            let Some(updated) = Sound::read(base, &read)? else {
                return Ok(None);
            };
            sound = updated;
        }
        if let Some((address, gain)) = sound.settled_gain_change() {
            write_memory(&process, address, &gain)?;
            return Ok(Sound::read(base, &read)?.map(|sound| sound.status));
        }
        Ok(Some(sound.status))
    }

    pub fn send_clicks(&self, expected: &LocalMatch, clicks: &[Click]) -> Result<(), InputFailure> {
        let game = self.readable_game.as_ref().ok_or(InputFailure {
            reason: InputError::MatchChanged,
            clicks_sent: 0,
        })?;
        input::send_clicks(game.id, clicks, || {
            matches!(
                observe_match(game, false),
                Ok(Observation::InMatch { player, .. }) if &player == expected
            )
        })
    }

    pub fn order_unit(
        &self,
        expected: &LocalMatch,
        unit_id: u32,
        order: crate::UnitOrder,
        active: impl Fn() -> bool,
    ) -> Result<(), InputFailure> {
        self.dispatch_order(expected, unit_id, commands::Order::Unit(order), active)
    }

    pub fn order_production(
        &self,
        expected: &LocalMatch,
        building_id: u32,
        order: crate::ProductionOrder,
        active: impl Fn() -> bool,
    ) -> Result<(), InputFailure> {
        self.dispatch_order(
            expected,
            building_id,
            commands::Order::Production(order),
            active,
        )
    }

    pub fn send_hud_clicks(
        &self,
        expected: &LocalMatch,
        clicks: &[Click],
        active: impl Fn() -> bool,
    ) -> Result<(), InputFailure> {
        let game = self.readable_game.as_ref().ok_or(InputFailure {
            reason: InputError::MatchChanged,
            clicks_sent: 0,
        })?;
        input::wait_for_game(game.id, &active).map_err(|reason| InputFailure {
            reason,
            clicks_sent: 0,
        })?;
        input::send_clicks(game.id, clicks, || {
            active()
                && matches!(
                    observe_match(game, false),
                    Ok(Observation::InMatch { player, .. }) if &player == expected
                )
        })
    }

    fn dispatch_order(
        &self,
        expected: &LocalMatch,
        object_id: u32,
        order: commands::Order,
        active: impl Fn() -> bool,
    ) -> Result<(), InputFailure> {
        let game = self.readable_game.as_ref().ok_or(InputFailure {
            reason: InputError::MatchChanged,
            clicks_sent: 0,
        })?;
        let (process, base) = open_game(
            game,
            PROCESS_VM_READ | PROCESS_VM_WRITE | PROCESS_VM_OPERATION,
        )
        .map_err(|_| InputFailure {
            reason: InputError::InputUnavailable,
            clicks_sent: 0,
        })?;
        commands::dispatch(
            &process,
            base,
            |address, bytes| read_memory(&process, address, bytes),
            expected,
            object_id,
            order,
            active,
        )
        .map_err(|reason| InputFailure {
            reason,
            clicks_sent: 0,
        })
    }
}

fn observe_match(game: &DetectedGame, capture_units: bool) -> io::Result<Observation> {
    let (process, image_base) = open_game(game, PROCESS_VM_READ)?;
    observation::observe(
        image_base,
        |address, bytes| read_memory(&process, address, bytes),
        capture_units,
    )
}
