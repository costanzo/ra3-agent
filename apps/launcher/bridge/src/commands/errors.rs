use crate::state::SnapshotError;
use ra3_agent_game::InputError;
use serde::Serialize;
use uuid::Uuid;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(
    tag = "reason",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum Reason {
    ControlBusy {
        conflict_id: Uuid,
    },
    ControlLost,
    InvalidHost,
    InvalidRequest,
    InvalidPoint,
    UnsupportedSource,
    MatchChanged,
    SnapshotUnavailable,
    InputBusy,
    InputUnavailable,
    UnitUnavailable,
    #[cfg(any(windows, test))]
    UnitContained,
    TargetUnavailable,
    BuildingUnavailable,
    ModeUnavailable,
    QueueChanged,
    QueueFull,
    TechLocked,
    ProtocolUnavailable,
    NotContained,
    CommandUnavailable,
    CommandUnsupportedMatch,
    CommandRejected,
    CommandUnconfirmed,
    SessionChanged,
    #[serde(rename = "unavailable")]
    SoundUnavailable,
    #[cfg(any(windows, test))]
    #[serde(rename = "busy")]
    SoundBusy,
    #[cfg(windows)]
    #[serde(rename = "write_failed")]
    SoundWriteFailed,
}

impl From<InputError> for Reason {
    fn from(error: InputError) -> Self {
        match error {
            InputError::MatchChanged => Self::MatchChanged,
            InputError::InputBusy => Self::InputBusy,
            InputError::InputUnavailable => Self::InputUnavailable,
            InputError::UnitUnavailable => Self::UnitUnavailable,
            InputError::CommandUnavailable => Self::CommandUnavailable,
            InputError::CommandUnsupportedMatch => Self::CommandUnsupportedMatch,
            InputError::CommandRejected => Self::CommandRejected,
            InputError::CommandUnconfirmed => Self::CommandUnconfirmed,
            InputError::TargetUnavailable => Self::TargetUnavailable,
        }
    }
}

impl From<SnapshotError> for Reason {
    fn from(error: SnapshotError) -> Self {
        match error {
            SnapshotError::MatchChanged => Self::MatchChanged,
            SnapshotError::Unavailable => Self::SnapshotUnavailable,
        }
    }
}
