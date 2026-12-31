use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(
    tag = "state",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum Status {
    Ready {
        session_id: Uuid,
        background_enabled: bool,
        output: Output,
    },
    Unavailable {
        reason: Unavailable,
    },
}

impl Status {
    pub fn demo(session_id: Uuid, enabled: bool) -> Self {
        Self::Ready {
            session_id,
            background_enabled: enabled,
            output: if enabled {
                Output::Unmuted
            } else {
                Output::Muted
            },
        }
    }

    #[cfg(windows)]
    pub fn native(session_id: Uuid, sound: ra3_agent_game::SoundStatus) -> Self {
        use ra3_agent_game::SoundOutput;
        let output = match sound.output {
            SoundOutput::Unmuted => Output::Unmuted,
            SoundOutput::Muted => Output::Muted,
            SoundOutput::FadingIn => Output::FadingIn,
            SoundOutput::FadingOut => Output::FadingOut,
        };
        Self::Ready {
            session_id,
            background_enabled: sound.background_enabled,
            output,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Unavailable {
    WaitingForGame,
    UnsupportedSource,
    #[cfg(windows)]
    UnsupportedBuild,
    #[cfg(any(windows, test))]
    AudioNotReady,
    #[cfg(any(windows, test))]
    ReadFailed,
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Output {
    Unmuted,
    Muted,
    #[cfg(windows)]
    FadingIn,
    #[cfg(windows)]
    FadingOut,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    pub session_id: Uuid,
    pub background_enabled: bool,
}
