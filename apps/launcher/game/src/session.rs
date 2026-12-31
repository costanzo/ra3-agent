use crate::{
    model::{InputError, LocalMatch, MapTerrain, Observation, SoundStatus},
    platform::windows::{
        input,
        process::{DetectedGame, GameReader, open_game, read_memory, write_memory, write_opcode},
    },
    profiles::steam_tuc_112::{
        build_info::{self, BuildSupport},
        camera, commands, observation,
        sound::Sound,
        terrain,
    },
};
use std::{io, sync::Arc};
use windows_sys::Win32::System::Threading::{
    PROCESS_VM_OPERATION, PROCESS_VM_READ, PROCESS_VM_WRITE,
};

#[derive(Clone)]
pub struct GameInspection {
    pub fingerprint: Option<String>,
    pub support: BuildSupport,
    readable_game: Option<DetectedGame>,
    reader: Option<Arc<GameReader>>,
}

impl DetectedGame {
    pub fn inspect(&self) -> io::Result<GameInspection> {
        let Some(path) = self.image.as_deref() else {
            return Ok(GameInspection {
                fingerprint: None,
                support: BuildSupport::Unknown,
                readable_game: None,
                reader: None,
            });
        };
        let build = build_info::inspect(path, self.created_at.is_some())?;
        Ok(GameInspection {
            fingerprint: Some(build.fingerprint),
            support: build.support,
            readable_game: (build.support == BuildSupport::Supported).then(|| self.clone()),
            reader: None,
        })
    }
}

impl GameInspection {
    /// Only the continuous sampler needs a persistent reader. Keep the
    /// original short-lived read path if a waitable handle is unavailable.
    pub fn prepare_capture(&mut self) {
        self.reader = self
            .readable_game
            .as_ref()
            .and_then(|game| GameReader::open(game).ok())
            .map(Arc::new);
    }

    pub fn capture_running(&self) -> bool {
        self.reader.as_ref().is_some_and(|reader| reader.running())
    }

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

    pub fn observe_match(&self) -> io::Result<Option<Observation>> {
        if let Some(reader) = &self.reader {
            return observation::observe(reader.base, |address, bytes| reader.read(address, bytes))
                .map(Some);
        }
        let Some(game) = &self.readable_game else {
            return Ok(None);
        };
        let (process, base) = open_game(game, PROCESS_VM_READ)?;
        observation::observe(base, |address, bytes| read_memory(&process, address, bytes)).map(Some)
    }

    pub fn sound(&self) -> io::Result<Option<SoundStatus>> {
        if let Some(reader) = &self.reader {
            return Ok(
                Sound::read(reader.base, &|address, bytes| reader.read(address, bytes))?
                    .map(|sound| sound.status),
            );
        }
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

    /// Center the local view without changing selection or issuing a simulation order.
    pub fn focus_camera(
        &self,
        expected: &LocalMatch,
        x: f32,
        y: f32,
        active: impl Fn() -> bool,
    ) -> Result<(), InputError> {
        let game = self
            .readable_game
            .as_ref()
            .ok_or(InputError::MatchChanged)?;
        let (process, base) = open_game(
            game,
            PROCESS_VM_READ | PROCESS_VM_WRITE | PROCESS_VM_OPERATION,
        )
        .map_err(|_| InputError::InputUnavailable)?;
        camera::focus(
            base,
            expected,
            [x, y],
            active,
            |address, bytes| read_memory(&process, address, bytes),
            |address, bytes| write_memory(&process, address, bytes),
        )
    }

    pub fn order_unit(
        &self,
        expected: &LocalMatch,
        unit_id: u32,
        order: crate::UnitOrder,
        active: impl Fn() -> bool,
    ) -> Result<(), InputError> {
        self.dispatch_order(expected, unit_id, commands::Order::Unit(order), active)
    }

    pub fn select_protocol(
        &self,
        expected: &LocalMatch,
        protocol_id: u32,
        active: impl Fn() -> bool,
    ) -> Result<(), InputError> {
        self.dispatch_order(
            expected,
            0,
            commands::Order::SelectProtocol(protocol_id),
            active,
        )
    }

    pub fn order_production(
        &self,
        expected: &LocalMatch,
        building_id: u32,
        order: crate::ProductionOrder,
        active: impl Fn() -> bool,
    ) -> Result<(), InputError> {
        self.dispatch_order(
            expected,
            building_id,
            commands::Order::Production(order),
            active,
        )
    }

    fn dispatch_order(
        &self,
        expected: &LocalMatch,
        object_id: u32,
        order: commands::Order,
        active: impl Fn() -> bool,
    ) -> Result<(), InputError> {
        let game = self
            .readable_game
            .as_ref()
            .ok_or(InputError::MatchChanged)?;
        let (process, base) = open_game(
            game,
            PROCESS_VM_READ | PROCESS_VM_WRITE | PROCESS_VM_OPERATION,
        )
        .map_err(|_| InputError::InputUnavailable)?;
        commands::dispatch(
            &process,
            base,
            |address, bytes| read_memory(&process, address, bytes),
            expected,
            object_id,
            order,
            active,
        )
    }
}
