use crate::state::GameState;
use ra3_agent_game::MapTerrain;
use std::{io, sync::Arc, time::Duration};
use tokio::{task::spawn_blocking, time::sleep};

// File and archive access can block while the game is loading a map. Never wait
// for it on the sampling worker or on the single-threaded HTTP runtime.
pub(super) async fn load(
    state: Arc<GameState>,
    source_key: u64,
    read: impl Fn() -> io::Result<MapTerrain> + Clone + Send + 'static,
) {
    for delay_ms in [0, 250, 1000, 3000] {
        if delay_ms != 0 {
            sleep(Duration::from_millis(delay_ms)).await;
        }
        if !state.needs_terrain(source_key) {
            return;
        }
        match spawn_blocking(read.clone()).await {
            Ok(Ok(terrain)) => {
                // The match may have ended or changed during the read.
                state.set_match_terrain(source_key, terrain);
                return;
            }
            Ok(Err(error)) => {
                eprintln!("cannot read native RA3 terrain: {error}");
                if matches!(
                    error.kind(),
                    io::ErrorKind::InvalidData
                        | io::ErrorKind::InvalidInput
                        | io::ErrorKind::Unsupported
                ) {
                    return;
                }
            }
            Err(error) => {
                eprintln!("native RA3 terrain task failed: {error}");
                return;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::telemetry::Source;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::sync::oneshot;

    fn terrain() -> MapTerrain {
        MapTerrain {
            name: "test".into(),
            width: 1,
            height: 1,
            step: 1,
            columns: 2,
            rows: 2,
            water_height: None,
            elevations: vec![0.; 4],
            landmarks: None,
            preview: Some(vec![42]),
        }
    }

    #[tokio::test]
    async fn transient_read_recovers_in_the_same_match_and_success_is_cached() {
        let state = Arc::new(GameState::new(Source::Native));
        state.begin_match(1, 0, None);
        let id = state.match_id().unwrap();
        let calls = Arc::new(AtomicUsize::new(0));
        let attempts = calls.clone();
        load(state.clone(), 1, move || {
            if attempts.fetch_add(1, Ordering::SeqCst) == 0 {
                return Err(io::ErrorKind::Interrupted.into());
            }
            Ok(terrain())
        })
        .await;
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert_eq!(state.match_map().unwrap().match_id, id);
        assert_eq!(state.map_preview(id).unwrap()[0], 42);
        let attempts = calls.clone();
        load(state, 1, move || {
            attempts.fetch_add(1, Ordering::SeqCst);
            Ok(terrain())
        })
        .await;
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn invalid_map_is_not_retried() {
        let state = Arc::new(GameState::new(Source::Native));
        state.begin_match(1, 0, None);
        let calls = Arc::new(AtomicUsize::new(0));
        let attempts = calls.clone();
        load(state.clone(), 1, move || {
            attempts.fetch_add(1, Ordering::SeqCst);
            Err(io::ErrorKind::InvalidData.into())
        })
        .await;
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        assert!(state.match_map().is_none());
    }

    #[tokio::test]
    async fn delayed_read_cannot_attach_map_or_preview_to_a_new_match() {
        let state = Arc::new(GameState::new(Source::Native));
        state.begin_match(1, 0, None);
        let (started, reading) = oneshot::channel();
        let started = Arc::new(std::sync::Mutex::new(Some(started)));
        let (resume, wait) = std::sync::mpsc::channel();
        let wait = Arc::new(std::sync::Mutex::new(wait));
        let task = tokio::spawn(load(state.clone(), 1, move || {
            started.lock().unwrap().take().unwrap().send(()).unwrap();
            wait.lock()
                .unwrap()
                .recv_timeout(Duration::from_secs(3))
                .unwrap();
            Ok(terrain())
        }));
        reading.await.unwrap();
        state.begin_match(2, 0, None);
        resume.send(()).unwrap();
        task.await.unwrap();
        assert!(state.match_map().is_none());
        assert!(state.map_preview(state.match_id().unwrap()).is_none());
    }
}
