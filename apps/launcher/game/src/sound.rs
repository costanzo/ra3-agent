//! Focus audio in the SHA-256-verified Steam TUC 1.12 build.

use std::io;

const LOSS_CALLBACK: usize = 0x13e770;
const PATCH_BYTE: usize = 7;
const ORIGINAL: [u8; 13] = [
    0x8b, 0x49, 0x40, 0x85, 0xc9, 0x74, 0x05, 0xe9, 0x04, 0xf5, 0xff, 0xff, 0xc3,
];
const RETURN: u8 = 0xc3;
const APP_ACTIVE: usize = 0x8d5c16;
const SOUND_SYSTEM: usize = 0x8e24a8;
const GAIN_FADER_VTABLE: usize = 0x86dbd0;
const ENGINE: usize = 0x40;
const FOCUS_FADER: usize = 0x94;
const CURRENT_GAIN: usize = 0x64;

type ReadMemory<'a> = dyn Fn(usize, &mut [u8]) -> io::Result<()> + 'a;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum SoundOutput {
    Unmuted,
    Muted,
    FadingIn,
    FadingOut,
}

#[derive(Clone, Copy)]
pub struct SoundStatus {
    pub background_enabled: bool,
    pub foreground: bool,
    pub output: SoundOutput,
}

impl SoundStatus {
    pub fn settled(self) -> bool {
        self.foreground
            || matches!(
                (self.background_enabled, self.output),
                (true, SoundOutput::Unmuted) | (false, SoundOutput::Muted)
            )
    }
}

pub(super) struct Sound {
    pub status: SoundStatus,
    gain_address: usize,
}

impl Sound {
    pub fn read(base: usize, read: &ReadMemory<'_>) -> io::Result<Option<Self>> {
        let mut callback = [0; ORIGINAL.len()];
        read(base + LOSS_CALLBACK, &mut callback)?;
        let opcode = callback[PATCH_BYTE];
        callback[PATCH_BYTE] = ORIGINAL[PATCH_BYTE];
        if callback != ORIGINAL || !matches!(opcode, 0xe9 | RETURN) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "unexpected focus audio callback",
            ));
        }

        let Some(system) = pointer(read, base + SOUND_SYSTEM)? else {
            return Ok(None);
        };
        let Some(engine) = pointer(read, system + ENGINE)? else {
            return Ok(None);
        };
        let Some(fader) = pointer(read, engine + FOCUS_FADER)? else {
            return Ok(None);
        };
        let mut data = [0; 0x6a];
        read(fader, &mut data)?;
        if value(&data, 0) as usize != base + GAIN_FADER_VTABLE {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "unexpected focus audio fader",
            ));
        }
        let mut active = [0];
        read(base + APP_ACTIVE, &mut active)?;
        let gain = match (data[0x68], data[0x69]) {
            (1, _) => 0x3c,     // Queued target gain.
            (0, 1 | 2) => 0x60, // Target gain for the active fade.
            (0, 0) => CURRENT_GAIN,
            _ => return Ok(None),
        };
        let gain_value = f32::from_bits(value(&data, gain));
        if !gain_value.is_finite() {
            return Ok(None);
        }
        let silent = gain_value <= f32::EPSILON;
        let output = match (gain == CURRENT_GAIN, silent) {
            (true, true) => SoundOutput::Muted,
            (true, false) => SoundOutput::Unmuted,
            (false, true) => SoundOutput::FadingOut,
            (false, false) => SoundOutput::FadingIn,
        };
        Ok(Some(Self {
            status: SoundStatus {
                background_enabled: opcode == RETURN,
                foreground: active[0] != 0,
                output,
            },
            gain_address: fader + CURRENT_GAIN,
        }))
    }

    pub fn patch(enabled: bool, base: usize) -> (usize, u8) {
        (
            base + LOSS_CALLBACK + PATCH_BYTE,
            if enabled {
                RETURN
            } else {
                ORIGINAL[PATCH_BYTE]
            },
        )
    }

    pub fn settled_gain_change(&self) -> Option<(usize, [u8; 4])> {
        if self.status.settled() {
            return None;
        }
        match self.status.output {
            // Let the mixer complete an in-flight fade before changing the idle gain.
            SoundOutput::FadingIn | SoundOutput::FadingOut => None,
            SoundOutput::Muted | SoundOutput::Unmuted => {
                let gain = if self.status.background_enabled {
                    1.0f32
                } else {
                    0.0f32
                };
                Some((self.gain_address, gain.to_le_bytes()))
            }
        }
    }
}

fn value(data: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(data[offset..offset + 4].try_into().unwrap())
}

fn pointer(read: &ReadMemory<'_>, address: usize) -> io::Result<Option<usize>> {
    let mut bytes = [0; 4];
    read(address, &mut bytes)?;
    let pointer = u32::from_le_bytes(bytes) as usize;
    Ok((pointer != 0).then_some(pointer))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uses_the_focus_fader_and_waits_for_a_queued_fade_before_writing_gain() {
        let base = 0x400000;
        let (system, engine, fader) = (0x20000000, 0x20001000, 0x20002000);
        let mut callback = ORIGINAL;
        callback[PATCH_BYTE] = RETURN;
        let mut data = [0; 0x6a];
        data[..4].copy_from_slice(&((base + GAIN_FADER_VTABLE) as u32).to_le_bytes());

        let read_sound = |callback: &[u8], data: &[u8]| {
            Sound::read(base, &|address, bytes| {
                match address {
                    address if address == base + LOSS_CALLBACK => bytes.copy_from_slice(callback),
                    address if address == base + SOUND_SYSTEM => {
                        bytes.copy_from_slice(&u32::to_le_bytes(system))
                    }
                    address if address == system as usize + ENGINE => {
                        bytes.copy_from_slice(&u32::to_le_bytes(engine))
                    }
                    address if address == engine as usize + FOCUS_FADER => {
                        bytes.copy_from_slice(&u32::to_le_bytes(fader))
                    }
                    address if address == fader as usize => bytes.copy_from_slice(data),
                    address if address == base + APP_ACTIVE => bytes[0] = 0,
                    _ => return Err(io::Error::other("unexpected address")),
                }
                Ok(())
            })
        };

        data[0x68] = 1;
        let sound = read_sound(&callback, &data).unwrap().unwrap();
        assert!(sound.status.output == SoundOutput::FadingOut);
        assert!(sound.settled_gain_change().is_none());

        data[0x68] = 0;
        let sound = read_sound(&callback, &data).unwrap().unwrap();
        assert_eq!(
            sound.settled_gain_change(),
            Some((fader as usize + CURRENT_GAIN, 1.0f32.to_le_bytes()))
        );

        callback[0] = 0x90;
        assert!(read_sound(&callback, &data).is_err());
    }
}
