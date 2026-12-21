use super::*;
use crate::{
    api::telemetry::Source,
    commands::{Controls, Input, Request},
    demo::DemoBackend,
};
use axum::body::to_bytes;

const FOCUS: &[u8] =
    br#"{"matchId":"00000000-0000-0000-0000-000000000000","target":{"x":42.5,"y":73.0}}"#;

fn with_host(host: &str) -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert(header::HOST, host.parse().unwrap());
    headers
}

async fn request(state: HttpState, host: &str, body: &[u8]) -> (StatusCode, String) {
    let response = focus_camera(State(state), with_host(host), Json::from_bytes(body)).await;
    read_response(response).await
}

async fn read_response(response: Response) -> (StatusCode, String) {
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    let status = response.status();
    let data = to_bytes(response.into_body(), 1024).await.unwrap();
    (status, String::from_utf8(data.to_vec()).unwrap())
}

#[tokio::test]
async fn camera_requires_local_host_strict_world_coordinates_and_native_source() {
    let game = Arc::new(GameState::new(Source::Demo));
    let demo = Arc::new(DemoBackend::new(game.clone()));
    let state = HttpState {
        commands: CommandService::demo(demo),
        game,
    };
    assert_eq!(
        request(state.clone(), "other.host", FOCUS).await,
        (StatusCode::FORBIDDEN, r#"{"reason":"invalid_host"}"#.into())
    );
    for target in [r#"{"x":4}"#, r#"{"x":4,"y":5,"z":6}"#, r#"{"x":"4","y":5}"#] {
        let payload = format!(r#"{{"matchId":"{}","target":{target}}}"#, Uuid::nil());
        assert_eq!(
            request(state.clone(), ADDR, payload.as_bytes()).await,
            (
                StatusCode::BAD_REQUEST,
                r#"{"reason":"invalid_request"}"#.into()
            )
        );
    }
    assert_eq!(
        request(state, ADDR, FOCUS).await,
        (
            StatusCode::NOT_IMPLEMENTED,
            r#"{"reason":"unsupported_source"}"#.into()
        )
    );
}

#[tokio::test]
async fn camera_and_unit_can_be_in_flight_together_without_a_camera_backlog() {
    use ra3_agent_game::UnitOrder;

    let game = Arc::new(GameState::new(Source::Native));
    let (controls, mut requests) = Controls::native();
    let state = HttpState {
        commands: CommandService::native(game.clone(), controls.clone()),
        game,
    };
    let order = Input::Unit {
        unit_id: 17,
        order: UnitOrder::Move([100, 0]),
    };
    // Poll both sends before reading the dispatch queue. No real game is involved.
    let (camera, unit, ()) = tokio::join!(biased;
        request(state.clone(), ADDR, FOCUS),
        controls.execute(Uuid::nil(), order),
        async {
            let Request::Camera(camera) = requests.try_recv().unwrap() else { panic!() };
            let Request::Input(unit) = requests.try_recv().unwrap() else { panic!() };
            assert_eq!(camera.focus.target.x, 42.5);
            assert_eq!(unit.match_id, Uuid::nil());
            assert!(matches!(unit.input, Input::Unit { unit_id: 17, .. }));
            assert_eq!(camera.permit.num_permits(), 1);
            assert_eq!(unit.permit.num_permits(), 1);
            assert_eq!(
                request(state.clone(), ADDR, FOCUS).await,
                (StatusCode::CONFLICT, r#"{"reason":"input_busy"}"#.into())
            );
            camera.reply.send(Ok(())).unwrap();
            assert!(unit.reply.send(Ok(())).is_ok());
        }
    );
    assert!(unit.is_ok());
    assert_eq!(camera.0, StatusCode::OK);
    assert_eq!(camera.1.as_bytes(), FOCUS);
    drop(requests);
    assert_eq!(
        request(state, ADDR, FOCUS).await,
        (
            StatusCode::SERVICE_UNAVAILABLE,
            r#"{"reason":"command_unavailable"}"#.into()
        )
    );
}

#[tokio::test]
async fn a_full_queue_is_retryable_and_a_closed_queue_is_unavailable() {
    let game = Arc::new(GameState::new(Source::Native));
    let (controls, mut requests) = Controls::native();
    let state = HttpState {
        commands: CommandService::native(game.clone(), controls.clone()),
        game,
    };
    let settings = sound::Settings {
        session_id: Uuid::nil(),
        background_enabled: true,
    };
    let movement = || async {
        let body = br#"{"matchId":"00000000-0000-0000-0000-000000000000","unitMove":{"unitId":42,"direction":"up"}}"#;
        let response = move_unit(
            State(state.clone()),
            with_host(ADDR),
            Json::from_bytes(body),
        )
        .await;
        read_response(response).await
    };
    let production = || async {
        let body = br#"{"matchId":"00000000-0000-0000-0000-000000000000","buildingId":"55","action":{"type":"sell"}}"#;
        let response = order_production(
            State(state.clone()),
            with_host(ADDR),
            Json::from_bytes(body),
        )
        .await;
        read_response(response).await
    };
    // Leave both queue slots occupied while input still has its own permit.
    let (camera, sound, ()) = tokio::join!(biased;
        request(state.clone(), ADDR, FOCUS),
        controls.set_sound(settings),
        async {
            assert_eq!(movement().await, (StatusCode::CONFLICT, r#"{"reason":"input_busy"}"#.into()));
            assert_eq!(production().await, (StatusCode::CONFLICT, r#"{"reason":"input_busy"}"#.into()));
            let Request::Camera(camera) = requests.try_recv().unwrap() else { panic!() };
            let Request::Sound { settings, reply } = requests.try_recv().unwrap() else { panic!() };
            assert!(settings.background_enabled);
            camera.reply.send(Ok(())).unwrap();
            assert!(reply.send(Ok(sound::Status::demo(settings.session_id, true))).is_ok());
        }
    );
    assert_eq!(camera.0, StatusCode::OK);
    assert!(sound.is_ok());
    drop(requests);
    assert_eq!(
        movement().await,
        (
            StatusCode::SERVICE_UNAVAILABLE,
            r#"{"reason":"input_unavailable"}"#.into()
        )
    );
    assert_eq!(
        production().await,
        (
            StatusCode::SERVICE_UNAVAILABLE,
            r#"{"reason":"command_unavailable"}"#.into()
        )
    );
}

#[tokio::test]
async fn command_failures_use_the_same_body_and_status_across_backends() {
    for (reason, status, code) in [
        (
            Reason::InvalidPoint,
            StatusCode::BAD_REQUEST,
            "invalid_point",
        ),
        (
            Reason::TargetUnavailable,
            StatusCode::UNPROCESSABLE_ENTITY,
            "target_unavailable",
        ),
        (
            Reason::CommandRejected,
            StatusCode::CONFLICT,
            "command_rejected",
        ),
        (
            Reason::CommandUnconfirmed,
            StatusCode::BAD_GATEWAY,
            "command_unconfirmed",
        ),
        (
            Reason::SoundUnavailable,
            StatusCode::SERVICE_UNAVAILABLE,
            "unavailable",
        ),
    ] {
        let response = command(with_host(ADDR), Ok(Json(())), async |_| {
            Err::<(), _>(reason)
        })
        .await;
        assert_eq!(
            read_response(response).await,
            (status, format!(r#"{{"reason":"{code}"}}"#))
        );
    }
}

#[tokio::test]
async fn native_movement_and_production_acknowledge_their_own_success_types() {
    let game = Arc::new(GameState::new(Source::Native));
    game.begin_match(1, 2, None);
    game.publish(1, crate::demo::capture::demo_sample(5000));
    let match_id = game.match_id().unwrap();
    let (controls, mut requests) = Controls::native();
    let state = HttpState {
        commands: CommandService::native(game.clone(), controls),
        game,
    };
    let move_body =
        format!(r#"{{"matchId":"{match_id}","unitMove":{{"unitId":12,"direction":"up"}}}}"#);
    let production_body =
        format!(r#"{{"matchId":"{match_id}","buildingId":"24","action":{{"type":"sell"}}}}"#);
    let ((), ()) = tokio::join!(
        async {
            let response = move_unit(
                State(state.clone()),
                with_host(ADDR),
                Json::from_bytes(move_body.as_bytes()),
            )
            .await;
            assert_eq!(
                read_response(response).await,
                (StatusCode::NO_CONTENT, String::new())
            );
            let response = order_production(
                State(state.clone()),
                with_host(ADDR),
                Json::from_bytes(production_body.as_bytes()),
            )
            .await;
            assert_eq!(
                read_response(response).await,
                (StatusCode::OK, r#"{"sequence":2}"#.into())
            );
        },
        async {
            for _ in 0..2 {
                let Request::Input(request) = requests.recv().await.unwrap() else {
                    panic!()
                };
                assert_eq!(request.match_id, match_id);
                request.reply.send(Ok(())).unwrap();
            }
        }
    );
}

#[tokio::test]
async fn unsupported_build_and_capture_failures_do_not_look_like_a_disconnect() {
    use crate::api::telemetry::{BuildSupport, CaptureHealth, CaptureState};
    let game = Arc::new(GameState::new(Source::Native));
    let (controls, _requests) = Controls::native();
    let state = HttpState {
        commands: CommandService::native(game.clone(), controls),
        game,
    };
    state
        .game
        .set_build(Some("unknown-build".into()), BuildSupport::Unsupported);
    assert_eq!(
        read_response(snapshot(State(state.clone())).await).await,
        (
            StatusCode::SERVICE_UNAVAILABLE,
            r#"{"reason":"unsupported_build"}"#.into()
        )
    );
    state
        .game
        .set_build(Some("current-build".into()), BuildSupport::Supported);
    for (capture, label) in [
        (CaptureState::ReadFailed, "read_failed"),
        (CaptureState::Observed, "observed"),
    ] {
        state.game.set_capture_health(CaptureHealth {
            capture,
            ..Default::default()
        });
        let reply = status(State(state.clone())).await.into_response();
        let (code, body) = read_response(reply).await;
        assert_eq!(code, StatusCode::OK);
        assert!(body.contains(&format!(r#""capture":"{label}""#)));
    }
    state.game.set_sound(sound::Status::Unavailable {
        reason: sound::Unavailable::ReadFailed,
    });
    let reply = get_sound(State(state)).await.into_response();
    assert_eq!(
        read_response(reply).await,
        (
            StatusCode::OK,
            r#"{"state":"unavailable","reason":"read_failed"}"#.into()
        )
    );
}

#[tokio::test]
async fn sound_changes_require_local_host_and_current_session() {
    let game = Arc::new(GameState::new(Source::Demo));
    let demo = Arc::new(DemoBackend::new(game.clone()));
    let state = HttpState {
        commands: CommandService::demo(demo),
        game,
    };
    let apply = |host: &'static str, session_id| {
        set_sound(
            State(state.clone()),
            with_host(host),
            Ok(Json(sound::Settings {
                session_id,
                background_enabled: true,
            })),
        )
    };
    let sound::Status::Ready { session_id, .. } = state.game.sound() else {
        panic!()
    };
    assert_eq!(
        read_response(apply("other.host", session_id).await).await,
        (StatusCode::FORBIDDEN, r#"{"reason":"invalid_host"}"#.into())
    );
    assert_eq!(
        read_response(apply(ADDR, Uuid::nil()).await).await,
        (
            StatusCode::CONFLICT,
            r#"{"reason":"session_changed"}"#.into()
        )
    );
    assert_eq!(apply(ADDR, session_id).await.status(), StatusCode::OK);
    assert!(matches!(
        state.game.sound(),
        sound::Status::Ready {
            background_enabled: true,
            ..
        }
    ));
}
