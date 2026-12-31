//! Each publication contains one coherent update and the source for a full reset.
//! A stalled reader never blocks capture or needs an unbounded queue of old frames.
use super::{
    delta::{self, Delta},
    sound,
    telemetry::{MissingReason, Snapshot, SnapshotState, Status},
};
use crate::state::{GameState, View};
use axum::response::sse::{Event, KeepAlive, Sse};
use futures_util::stream::{self, Stream};
use serde::Serialize;
use std::{
    convert::Infallible,
    sync::{Arc, OnceLock},
    time::{Duration, Instant},
};
use tokio::{sync::watch, time::timeout_at};

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Update<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<&'a Status>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sound: Option<sound::Status>,
    // Omission means unchanged. Explicit null clears a previous sample or reason.
    #[serde(skip_serializing_if = "Option::is_none")]
    snapshot: Option<Option<&'a Snapshot>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    snapshot_reason: Option<Option<MissingReason>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    map_ready: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    delta: Option<Delta<'a>>,
}

impl<'a> Update<'a> {
    fn full(view: &'a View) -> Self {
        Self {
            status: Some(&view.status),
            sound: Some(view.sound),
            snapshot: Some(view.snapshot.as_deref()),
            snapshot_reason: Some(view.snapshot_reason),
            map_ready: Some(view.map_ready),
            delta: None,
        }
    }

    fn encode(self, name: &'static str) -> Event {
        Event::default()
            .event(name)
            .json_data(self)
            .expect("serialize bridge event")
    }

    fn change(old: &'a View, new: &'a View) -> Option<Event> {
        if old.status.match_id != new.status.match_id {
            if new.status.match_id.is_some() {
                return Some(Self::full(new).encode("init"));
            }
            // Clear match-scoped data even if the first sample never arrived.
            let end = Self {
                sound: (old.sound != new.sound).then_some(new.sound),
                ..Self::full(new)
            };
            return Some(end.encode("match_end"));
        }
        let mut update = Self {
            status: (old.status != new.status).then_some(&new.status),
            sound: (old.sound != new.sound).then_some(new.sound),
            snapshot_reason: (old.snapshot_reason != new.snapshot_reason)
                .then_some(new.snapshot_reason),
            map_ready: (old.map_ready != new.map_ready).then_some(new.map_ready),
            ..Self::default()
        };
        let name = match (old.snapshot.as_deref(), new.snapshot.as_deref()) {
            (Some(before), Some(after)) if after.sequence != before.sequence => {
                let delta = delta::between(before, after);
                let tick = delta.is_tick();
                update.delta = Some(delta);
                if tick { "tick" } else { "snapshot_delta" }
            }
            (None, Some(_)) | (Some(_), None) => {
                update.snapshot = Some(new.snapshot.as_deref());
                "snapshot"
            }
            _ if old.status.snapshot_state != SnapshotState::Stale
                && new.status.snapshot_state == SnapshotState::Stale =>
            {
                "snapshot_stale"
            }
            _ if update.map_ready.is_some() => "map_ready",
            _ if update.sound.is_some() => "sound",
            _ if update.status.is_some() || update.snapshot_reason.is_some() => "status",
            _ => return None,
        };
        Some(update.encode(name))
    }
}

struct Publication {
    revision: u64,
    view: View,
    sampled_at: Instant,
    update: Option<Event>,
    init: OnceLock<Event>,
}

impl Publication {
    fn next(previous: Option<&Self>, mut view: View) -> Option<Self> {
        let mut sampled_at = Instant::now();
        if let Some(old) = previous
            && let (Some(before), Some(after)) = (
                &old.view.status.capture_health,
                &mut view.status.capture_health,
            )
            && before.pid == after.pid
            && (after.pid.is_none() || old.sampled_at.elapsed() < Duration::from_secs(1))
        {
            // Poll duration jitter should not publish ten otherwise identical statuses a second.
            after.poll_ms = before.poll_ms;
            sampled_at = old.sampled_at;
        }
        if let Some(sample) = &mut view.snapshot
            && sample.freshness != view.status.snapshot_state
        {
            // The monotonic deadline can pass without the underlying observation changing.
            if let Some(stale) = previous.and_then(|p| p.view.snapshot.as_ref()).filter(|s| {
                s.match_id == sample.match_id
                    && s.sequence == sample.sequence
                    && s.freshness == SnapshotState::Stale
            }) {
                *sample = stale.clone();
            } else {
                Arc::make_mut(sample).freshness = view.status.snapshot_state;
            }
        }
        let update = match previous {
            Some(p) => Some(Update::change(&p.view, &view)?),
            None => None,
        };
        Some(Self {
            revision: previous.map_or(1, |p| p.revision + 1),
            view,
            sampled_at,
            update,
            init: OnceLock::new(),
        })
    }

    fn event(&self, seen: u64) -> Event {
        if seen + 1 == self.revision
            && let Some(update) = &self.update
        {
            return update.clone();
        }
        self.init
            .get_or_init(|| Update::full(&self.view).encode("init"))
            .clone()
    }
}

#[derive(Clone)]
pub(super) struct Events {
    game: Arc<GameState>,
    latest: watch::Sender<Option<Publication>>,
}

impl Events {
    pub(super) fn start(game: Arc<GameState>) -> Self {
        let events = Self {
            game,
            latest: watch::channel(None).0,
        };
        tokio::spawn(events.clone().run());
        events
    }

    fn refresh(&self) {
        if self.latest.receiver_count() == 0 {
            self.latest.send_if_modified(|last| last.take().is_some());
            return;
        }
        let view = self.game.view();
        self.latest.send_if_modified(|last| {
            if let Some(change) = Publication::next(last.as_ref(), view) {
                *last = Some(change);
                true
            } else {
                false
            }
        });
    }

    async fn run(self) {
        let mut changes = self.game.changes();
        while !*changes.borrow_and_update() {
            self.refresh();
            let expires_at = self
                .latest
                .borrow()
                .as_ref()
                .and_then(|p| p.view.expires_at);
            // The monotonic deadline is independent of both capture and SSE heartbeats.
            if let Some(deadline) = expires_at {
                let _ = timeout_at(deadline.into(), changes.changed()).await;
            } else {
                let _ = changes.changed().await;
            }
        }
        self.latest.send_replace(None);
    }

    pub(super) fn subscribe(&self) -> Sse<impl Stream<Item = Result<Event, Infallible>> + use<>> {
        let mut rx = self.latest.subscribe();
        // Subscribing must not publish a half-finished native poll to other readers.
        if rx.borrow().is_some() || *self.game.changes().borrow() {
            rx.mark_changed();
        } else {
            self.game.notify();
        }
        let stream = stream::unfold((rx, 0), |(mut rx, revision)| async move {
            rx.changed().await.ok()?;
            let (event, current) = {
                let latest = rx.borrow_and_update();
                let publication = latest.as_ref()?;
                (publication.event(revision), publication.revision)
            };
            Some((Ok(event), (rx, current)))
        });
        Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(1)))
    }
}

#[cfg(test)]
mod tests;
