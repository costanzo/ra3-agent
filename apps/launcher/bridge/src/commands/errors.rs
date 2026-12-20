use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Failure {
    pub reason: Reason,
    pub clicks_sent: usize,
}

impl Failure {
    pub fn new(reason: Reason) -> Self {
        Self {
            reason,
            clicks_sent: 0,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    InvalidRequest,
    InvalidHost,
    UnsupportedSource,
    #[cfg(windows)]
    MatchChanged,
    #[cfg(windows)]
    InvalidPoint,
    #[cfg(windows)]
    InputBusy,
    #[cfg(windows)]
    InputUnavailable,
    #[cfg(windows)]
    SnapshotUnavailable,
    #[cfg(windows)]
    UnitUnavailable,
    #[cfg(windows)]
    UnitContained,
    #[cfg(windows)]
    CommandUnavailable,
    #[cfg(windows)]
    CommandUnsupportedMatch,
    #[cfg(windows)]
    CommandRejected,
    #[cfg(windows)]
    CommandUnconfirmed,
    #[cfg(windows)]
    TargetUnavailable,
    #[cfg(windows)]
    NotContained,
    #[cfg(windows)]
    TechLocked,
}

#[cfg(windows)]
impl From<ra3_agent_game::InputError> for Failure {
    fn from(error: ra3_agent_game::InputError) -> Self {
        Self::new(error.into())
    }
}

#[cfg(windows)]
impl From<ra3_agent_game::InputError> for Reason {
    fn from(error: ra3_agent_game::InputError) -> Self {
        use ra3_agent_game::InputError;
        match error {
            InputError::MatchChanged => Reason::MatchChanged,
            InputError::InputBusy => Reason::InputBusy,
            InputError::InputUnavailable => Reason::InputUnavailable,
            InputError::UnitUnavailable => Reason::UnitUnavailable,
            InputError::CommandUnavailable => Reason::CommandUnavailable,
            InputError::CommandUnsupportedMatch => Reason::CommandUnsupportedMatch,
            InputError::CommandRejected => Reason::CommandRejected,
            InputError::CommandUnconfirmed => Reason::CommandUnconfirmed,
            InputError::TargetUnavailable => Reason::TargetUnavailable,
        }
    }
}

pub fn command_error(reason: crate::commands::Reason) -> crate::api::orders::Error {
    use crate::api::orders::Error;

    match reason {
        Reason::InvalidHost => Error::InvalidHost,
        Reason::InvalidRequest => Error::InvalidRequest,
        Reason::UnsupportedSource => Error::UnsupportedSource,
        #[cfg(windows)]
        Reason::MatchChanged => Error::MatchChanged,
        #[cfg(windows)]
        Reason::SnapshotUnavailable => Error::SnapshotUnavailable,
        #[cfg(windows)]
        Reason::UnitUnavailable => Error::BuildingUnavailable,
        #[cfg(windows)]
        Reason::InputBusy => Error::InputBusy,
        #[cfg(windows)]
        Reason::CommandUnsupportedMatch => Error::CommandUnsupportedMatch,
        #[cfg(windows)]
        Reason::CommandRejected | Reason::TargetUnavailable => Error::CommandRejected,
        #[cfg(windows)]
        Reason::CommandUnconfirmed => Error::CommandUnconfirmed,
        #[cfg(windows)]
        Reason::NotContained => Error::NotContained,
        #[cfg(windows)]
        Reason::TechLocked => Error::TechLocked,
        #[cfg(windows)]
        Reason::InvalidPoint => Error::InvalidPoint,
        #[cfg(windows)]
        _ => Error::CommandUnavailable,
    }
}

#[cfg(windows)]
impl From<crate::state::SnapshotError> for Reason {
    fn from(error: crate::state::SnapshotError) -> Self {
        match error {
            crate::state::SnapshotError::MatchChanged => Self::MatchChanged,
            crate::state::SnapshotError::Unavailable => Self::SnapshotUnavailable,
        }
    }
}

impl From<crate::state::SnapshotError> for crate::api::orders::Error {
    fn from(error: crate::state::SnapshotError) -> Self {
        match error {
            crate::state::SnapshotError::MatchChanged => Self::MatchChanged,
            crate::state::SnapshotError::Unavailable => Self::SnapshotUnavailable,
        }
    }
}
