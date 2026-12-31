use super::*;
use crate::{
    api::telemetry::{CaptureHealth, CaptureState, GamePhase, Source},
    demo::capture::demo_sample,
    state::CaptureTime,
};
use axum::{body::BodyDataStream, response::IntoResponse};
use futures_util::StreamExt;
use serde_json::{Value, json};
use tokio::time::timeout;

fn stream(events: &Events) -> BodyDataStream {
    let response = events.subscribe().into_response();
    assert_eq!(response.headers()["content-type"], "text/event-stream");
    response.into_body().into_data_stream()
}

async fn read(body: &mut BodyDataStream, name: &str) -> Value {
    let bytes = timeout(Duration::from_secs(2), body.next())
        .await
        .expect("event timeout")
        .expect("stream ended")
        .unwrap();
    let text = std::str::from_utf8(&bytes).unwrap();
    let data = text
        .strip_prefix(&format!("event: {name}\ndata: "))
        .unwrap_or_else(|| panic!("expected {name}, got {}", text.lines().next().unwrap()));
    serde_json::from_str(data.strip_suffix("\n\n").unwrap()).unwrap()
}

#[tokio::test]
async fn idle_stays_quiet_heartbeats_do_not_advance_and_shutdown_closes_every_connection() {
    let game = Arc::new(GameState::new(Source::Demo));
    let events = Events::start(game.clone());
    game.set_phase(GamePhase::Menu);
    game.notify();
    tokio::task::yield_now().await;
    assert!(events.latest.borrow().is_none());

    let mut first = stream(&events);
    let mut second = stream(&events);
    let menu = read(&mut first, "init").await;
    assert_eq!(menu, read(&mut second, "init").await);
    assert_eq!(menu["status"]["gamePhase"], "menu");
    assert_eq!(menu["snapshot"], Value::Null);
    assert_eq!(menu["snapshotReason"], Value::Null);
    assert_eq!(menu["mapReady"], false);

    game.notify();
    let keep_alive = timeout(Duration::from_secs(2), first.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(keep_alive.as_ref(), b":\n\n");
    assert_eq!(events.latest.borrow().as_ref().unwrap().revision, 1);
    game.stop_events();
    timeout(Duration::from_secs(1), async {
        for body in [&mut first, &mut second] {
            while let Some(chunk) = body.next().await {
                assert_eq!(chunk.unwrap().as_ref(), b":\n\n");
            }
        }
        assert!(stream(&events).next().await.is_none());
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn new_match_frames_lag_recovery_and_match_end_are_coherent() {
    let game = Arc::new(GameState::new(Source::Demo));
    let events = Events::start(game.clone());
    let mut fast = stream(&events);
    let mut slow = stream(&events);
    read(&mut fast, "init").await;
    read(&mut slow, "init").await;
    game.begin_match(1, 2, None);
    let sample = demo_sample(5000);
    game.publish(1, sample.clone());
    game.notify();
    let first = read(&mut fast, "init").await;
    assert_eq!(first, read(&mut slow, "init").await);
    assert_eq!(first["snapshot"]["matchId"], first["status"]["matchId"]);
    assert_eq!(first["mapReady"], true);
    assert_eq!(first["snapshot"]["sequence"], 1);
    assert!(first.get("terrain").is_none());

    game.publish(1, sample);
    game.notify();
    let tick = read(&mut fast, "tick").await;
    assert!(tick.get("snapshot").is_none());
    assert!(tick.get("status").is_none());
    assert_eq!(tick["delta"]["baseSequence"], 1);
    assert_eq!(tick["delta"]["sequence"], 2);

    game.publish(1, demo_sample(5100));
    game.notify();
    let patch = read(&mut fast, "snapshot_delta").await;
    assert_eq!(patch["delta"]["baseSequence"], 2);
    assert_eq!(patch["delta"]["sequence"], 3);
    assert_eq!(
        patch["delta"]["credits"],
        patch["status"]["localPlayerCredits"]
    );
    assert!(patch["delta"].get("units").is_none());
    let reset = read(&mut slow, "init").await;
    assert_eq!(reset["snapshot"]["sequence"], 3);
    assert_eq!(reset, read(&mut stream(&events), "init").await);

    game.invalidate_snapshot();
    game.notify();
    let stale = read(&mut fast, "snapshot_stale").await;
    assert_eq!(stale["status"]["snapshotState"], "stale");
    assert!(stale.get("snapshot").is_none());

    game.begin_match(2, 2, None);
    game.notify();
    let next = read(&mut fast, "init").await;
    assert_ne!(next["status"]["matchId"], first["status"]["matchId"]);
    assert_eq!(next["snapshot"], Value::Null);
    assert_eq!(next["snapshotReason"], "waiting_for_sample");
    game.publish(2, demo_sample(5000));
    game.notify();
    let full = read(&mut fast, "snapshot").await;
    assert_eq!(full["snapshot"]["sequence"], 1);
    assert_eq!(full["snapshot"]["matchId"], next["status"]["matchId"]);
    assert_eq!(full.get("snapshotReason"), Some(&Value::Null));

    game.set_phase(GamePhase::Menu);
    game.notify();
    let end = read(&mut fast, "match_end").await;
    assert_eq!(end["status"]["matchId"], Value::Null);
    assert_eq!(end.get("snapshot"), Some(&Value::Null));
    assert_eq!(end["mapReady"], false);
    assert!(end.get("sound").is_none());
}

#[tokio::test]
async fn no_capture_is_needed_to_expire_a_frame() {
    let game = Arc::new(GameState::new(Source::Native));
    game.begin_match(1, 2, None);
    let mut captured = CaptureTime::now();
    captured.instant -= Duration::from_millis(6700);
    game.publish_at(1, demo_sample(5000), captured);
    let events = Events::start(game.clone());
    let mut body = stream(&events);
    assert_eq!(
        read(&mut body, "init").await["snapshot"]["freshness"],
        "fresh"
    );
    let expired = read(&mut body, "snapshot_stale").await;
    assert_eq!(expired["status"]["snapshotState"], "stale");
    let reset = read(&mut stream(&events), "init").await;
    assert_eq!(reset["snapshot"]["freshness"], "stale");
    assert_eq!(reset["snapshot"]["sequence"], 1);
}

#[tokio::test]
async fn partial_metadata_only_reports_changed_sections() {
    let game = Arc::new(GameState::new(Source::Native));
    let events = Events::start(game.clone());
    let health = |poll_ms, capture| CaptureHealth {
        pid: Some(42),
        poll_ms,
        capture,
        ..Default::default()
    };
    game.set_capture_health(health(2, CaptureState::Unavailable));
    let mut body = stream(&events);
    read(&mut body, "init").await;
    game.set_capture_health(health(9, CaptureState::Unavailable));
    let sound = sound::Status::demo(uuid::Uuid::new_v4(), true);
    game.set_sound(sound);
    game.notify();
    assert_eq!(read(&mut body, "sound").await, json!({"sound": sound}));
    game.set_capture_health(health(1, CaptureState::ReadFailed));
    game.notify();
    let status = read(&mut body, "status").await;
    assert_eq!(status["status"]["captureHealth"]["capture"], "read_failed");
    assert!(status.get("sound").is_none());
    game.begin_match(2, 2, None);
    game.notify();
    let joined = read(&mut body, "init").await;
    assert_eq!(joined["snapshotReason"], "capture_unavailable");
    game.set_match_terrain(
        2,
        ra3_agent_game::MapTerrain {
            name: "map".into(),
            width: 1,
            height: 1,
            step: 1,
            columns: 2,
            rows: 2,
            water_height: None,
            elevations: vec![1.; 4],
            landmarks: None,
            preview: None,
        },
    );
    assert_eq!(
        read(&mut body, "map_ready").await,
        json!({"mapReady": true})
    );
}
