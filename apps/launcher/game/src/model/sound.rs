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
