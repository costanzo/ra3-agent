//! An exclusive controller belongs to one match. Expiry only frees the slot,
//! it never lets a delayed request from an old controller acquire it again.
use super::GameState;
use crate::commands::Reason;
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};
use uuid::Uuid;

const TTL: Duration = Duration::from_secs(5);

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Change {
    Acquire {
        #[serde(with = "uuid::serde::hyphenated")]
        match_id: Uuid,
    },
    TakeOver {
        #[serde(with = "uuid::serde::hyphenated")]
        match_id: Uuid,
        #[serde(with = "uuid::serde::hyphenated")]
        conflict_id: Uuid,
    },
    Renew {
        #[serde(with = "uuid::serde::hyphenated")]
        match_id: Uuid,
        #[serde(with = "uuid::serde::hyphenated")]
        lease_id: Uuid,
    },
    Release {
        #[serde(with = "uuid::serde::hyphenated")]
        match_id: Uuid,
        #[serde(with = "uuid::serde::hyphenated")]
        lease_id: Uuid,
    },
}

#[derive(Clone, Copy, Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Control {
    pub match_id: Uuid,
    pub lease_id: Uuid,
}

pub(super) struct Lease {
    id: Uuid,
    // Public identifier for confirming this particular conflict, never an order credential.
    conflict_id: Uuid,
    expires: Instant,
}

impl GameState {
    pub(crate) fn change_control(&self, change: Change) -> Result<Option<Control>, Reason> {
        let mut state = self.0.write().expect("game state");
        let current = state.current_match.as_mut().ok_or(Reason::MatchChanged)?;
        let match_id = match change {
            Change::Acquire { match_id }
            | Change::TakeOver { match_id, .. }
            | Change::Renew { match_id, .. }
            | Change::Release { match_id, .. } => match_id,
        };
        if match_id != current.id {
            return Err(Reason::MatchChanged);
        }
        let now = Instant::now();
        let live = current.lease.as_mut().filter(|l| l.expires > now);
        match change {
            Change::Acquire { .. } => {
                if let Some(holder) = live {
                    return Err(Reason::ControlBusy {
                        conflict_id: holder.conflict_id,
                    });
                }
            }
            Change::TakeOver { conflict_id, .. } => {
                if !live.is_some_and(|holder| holder.conflict_id == conflict_id) {
                    return Err(Reason::ControlLost);
                }
            }
            Change::Renew { lease_id, .. } | Change::Release { lease_id, .. } => {
                let holder = live
                    .filter(|holder| holder.id == lease_id)
                    .ok_or(Reason::ControlLost)?;
                if matches!(change, Change::Release { .. }) {
                    current.lease = None;
                    return Ok(None);
                }
                holder.expires = now + TTL;
                return Ok(Some(Control { match_id, lease_id }));
            }
        }
        let lease_id = Uuid::new_v4();
        current.lease = Some(Lease {
            id: lease_id,
            conflict_id: Uuid::new_v4(),
            expires: now + TTL,
        });
        Ok(Some(Control { match_id, lease_id }))
    }

    pub(crate) fn check_control(&self, control: Control) -> Result<(), Reason> {
        let state = self.0.read().expect("game state");
        let current = state
            .current_match
            .as_ref()
            .filter(|m| m.id == control.match_id)
            .ok_or(Reason::MatchChanged)?;
        current.check_lease(control.lease_id)
    }
}

impl super::Match {
    pub(super) fn check_lease(&self, lease_id: Uuid) -> Result<(), Reason> {
        if self
            .lease
            .as_ref()
            .is_some_and(|l| l.id == lease_id && l.expires > Instant::now())
        {
            Ok(())
        } else {
            Err(Reason::ControlLost)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::telemetry::Source;

    #[test]
    fn only_the_current_holder_can_renew_or_release_until_expiry_or_match_change() {
        let state = GameState::new(Source::Demo);
        state.begin_match(1, 1, None);
        let match_id = state.match_id().unwrap();
        let acquire = || state.change_control(Change::Acquire { match_id });
        let conflict = || match acquire() {
            Err(Reason::ControlBusy { conflict_id }) => conflict_id,
            other => panic!("expected an active lease, got {other:?}"),
        };
        let takeover = |conflict_id| {
            state.change_control(Change::TakeOver {
                match_id,
                conflict_id,
            })
        };
        let first = acquire().unwrap().unwrap();
        let first_conflict = conflict();
        assert_ne!(first_conflict, first.lease_id);
        let renew = |lease_id| state.change_control(Change::Renew { match_id, lease_id });
        let release = |lease_id| state.change_control(Change::Release { match_id, lease_id });
        assert_eq!(renew(first.lease_id), Ok(Some(first)));
        assert_eq!(conflict(), first_conflict);
        assert_eq!(renew(first_conflict), Err(Reason::ControlLost));
        let next = takeover(first_conflict).unwrap().unwrap();
        let next_conflict = conflict();
        assert_ne!(next_conflict, first_conflict);
        assert_eq!(takeover(first_conflict), Err(Reason::ControlLost));
        assert_eq!(state.check_control(first), Err(Reason::ControlLost));
        assert_eq!(renew(first.lease_id), Err(Reason::ControlLost));
        assert_eq!(release(first.lease_id), Err(Reason::ControlLost));
        assert_eq!(state.check_control(next), Ok(()));
        assert_eq!(release(next.lease_id), Ok(None));
        assert_eq!(state.check_control(next), Err(Reason::ControlLost));
        assert_eq!(takeover(next_conflict), Err(Reason::ControlLost));
        let old = acquire().unwrap().unwrap();
        assert_eq!(takeover(next_conflict), Err(Reason::ControlLost));
        let old_conflict = conflict();
        state
            .0
            .write()
            .unwrap()
            .current_match
            .as_mut()
            .unwrap()
            .lease
            .as_mut()
            .unwrap()
            .expires = Instant::now();
        assert_eq!(state.check_control(old), Err(Reason::ControlLost));
        assert_eq!(renew(old.lease_id), Err(Reason::ControlLost));
        assert_eq!(takeover(old_conflict), Err(Reason::ControlLost));
        let last = acquire().unwrap().unwrap();
        state.begin_match(2, 1, None);
        assert_eq!(state.check_control(last), Err(Reason::MatchChanged));
        assert_eq!(acquire(), Err(Reason::MatchChanged));
        assert!(
            state
                .change_control(Change::Acquire {
                    match_id: state.match_id().unwrap()
                })
                .is_ok()
        );
    }
}
