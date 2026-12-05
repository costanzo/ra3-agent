#[derive(Clone, Copy, Debug)]
pub enum InputError {
    MatchChanged,
    GameNotForeground,
    InvalidPoint,
    InputBusy,
    InputUnavailable,
    InputFailed,
    UnitUnavailable,
    CommandUnavailable,
    CommandUnsupportedMatch,
    CommandRejected,
    CommandUnconfirmed,
    TargetUnavailable,
}

#[derive(Debug)]
pub struct InputFailure {
    pub reason: InputError,
    pub clicks_sent: usize,
}
