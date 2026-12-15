use serde::Serialize;

#[derive(Serialize)]
pub struct Receipt {
    pub sequence: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Error {
    InvalidHost,
    InvalidRequest,
    UnsupportedSource,
    MatchChanged,
    SnapshotUnavailable,
    BuildingUnavailable,
    UnitUnavailable,
    ModeUnavailable,
    QueueChanged,
    QueueFull,
    TechLocked,
    ProtocolUnavailable,
    NotContained,
    InvalidPoint,
    #[cfg(windows)]
    InputBusy,
    #[cfg(windows)]
    CommandUnavailable,
    #[cfg(windows)]
    CommandUnsupportedMatch,
    #[cfg(windows)]
    CommandRejected,
    #[cfg(windows)]
    CommandUnconfirmed,
}
