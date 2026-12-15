#[derive(Clone, Copy, Debug)]
pub enum InputError {
    MatchChanged,
    InputBusy,
    InputUnavailable,
    UnitUnavailable,
    CommandUnavailable,
    CommandUnsupportedMatch,
    CommandRejected,
    CommandUnconfirmed,
    TargetUnavailable,
}
