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
        controls.execute(Control {match_id:Uuid::nil(),lease_id:Uuid::nil()}, order),
        async {
            let Request::Camera(camera) = requests.try_recv().unwrap() else { panic!() };
            let Request::Input(unit) = requests.try_recv().unwrap() else { panic!() };
            assert_eq!(camera.focus.target.x, 42.5);
            assert_eq!(unit.control.match_id, Uuid::nil());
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
    state.game.begin_match(1, 1, None);
    let match_id = state.game.match_id().unwrap();
    let headers = authorized(&state.game, match_id);
    let settings = sound::Settings {
        session_id: Uuid::nil(),
        background_enabled: true,
    };
    let movement = || async {
        let body =
            format!(r#"{{"matchId":"{match_id}","unitMove":{{"unitId":42,"direction":"up"}}}}"#);
        read_response(
            move_unit(
                State(state.clone()),
                headers.clone(),
                Json::from_bytes(body.as_bytes()),
            )
            .await,
        )
        .await
    };
    let production = || async {
        let body =
            format!(r#"{{"matchId":"{match_id}","buildingId":"55","action":{{"type":"sell"}}}}"#);
        read_response(
            order_production(
                State(state.clone()),
                headers.clone(),
                Json::from_bytes(body.as_bytes()),
            )
            .await,
        )
        .await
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
        let response = command(&with_host(ADDR), Ok(Json(())), async |_| {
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
    let headers = authorized(&state.game, match_id);
    let move_body =
        format!(r#"{{"matchId":"{match_id}","unitMove":{{"unitId":12,"direction":"up"}}}}"#);
    let production_body =
        format!(r#"{{"matchId":"{match_id}","buildingId":"24","action":{{"type":"sell"}}}}"#);
    let ((), ()) = tokio::join!(
        async {
            let response = move_unit(
                State(state.clone()),
                headers.clone(),
                Json::from_bytes(move_body.as_bytes()),
            )
            .await;
            assert_eq!(
                read_response(response).await,
                (StatusCode::NO_CONTENT, String::new())
            );
            let response = order_production(
                State(state.clone()),
                headers.clone(),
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
                assert_eq!(request.control.match_id, match_id);
                request.reply.send(Ok(())).unwrap();
            }
        }
    );
}

#[tokio::test]
async fn native_pre_submit_abort_distinguishes_control_loss_from_match_change() {
    use Reason::{CommandUnconfirmed, ControlLost, MatchChanged};
    enum Transition {
        Keep,
        Release,
        Switch,
    }
    for (transition, reported, expected) in [
        (Transition::Keep, MatchChanged, MatchChanged),
        (Transition::Release, MatchChanged, ControlLost),
        (Transition::Switch, MatchChanged, MatchChanged),
        (Transition::Release, CommandUnconfirmed, CommandUnconfirmed),
    ] {
        let game = Arc::new(GameState::new(Source::Native));
        game.begin_match(1, 1, None);
        let match_id = game.match_id().unwrap();
        let control = game
            .change_control(Change::Acquire { match_id })
            .unwrap()
            .unwrap();
        let (controls, mut requests) = Controls::native();
        let service = CommandService::native(game.clone(), controls);
        let order = Input::Unit {
            unit_id: 17,
            order: ra3_agent_game::UnitOrder::Move([100, 0]),
        };
        let (result, ()) = tokio::join!(service.execute(control, order), async {
            let Request::Input(request) = requests.recv().await.unwrap() else {
                panic!()
            };
            match transition {
                Transition::Keep => {}
                Transition::Release => {
                    game.change_control(Change::Release {
                        match_id,
                        lease_id: control.lease_id,
                    })
                    .unwrap();
                }
                Transition::Switch => game.begin_match(2, 1, None),
            }
            request.reply.send(Err(reported)).unwrap();
        });
        assert_eq!(result, Err(expected));
    }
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

fn authorized(game: &GameState, match_id: Uuid) -> HeaderMap {
    let mut headers = with_host(ADDR);
    let control = game
        .change_control(Change::Acquire { match_id })
        .unwrap()
        .unwrap();
    headers.insert(
        "x-ra3-control",
        control.lease_id.to_string().parse().unwrap(),
    );
    headers
}

#[tokio::test]
async fn control_has_one_owner_and_stale_or_missing_headers_cannot_order() {
    let game = Arc::new(GameState::new(Source::Demo));
    let demo = Arc::new(DemoBackend::new(game.clone()));
    game.begin_match(1, 2, None);
    demo.publish(1, crate::demo::capture::demo_sample(5000));
    let match_id = game.match_id().unwrap();
    let state = HttpState {
        commands: CommandService::demo(demo),
        game,
    };
    let body = format!(
        r#"{{"matchId":"{match_id}","unitId":"starting-0","action":{{"type":"set_stance","stance":"hold_fire"}}}}"#
    );
    let issue = |headers| {
        order_unit(
            State(state.clone()),
            headers,
            Json::from_bytes(body.as_bytes()),
        )
    };
    let old = authorized(&state.game, match_id);
    let Err(Reason::ControlBusy { conflict_id }) =
        state.game.change_control(Change::Acquire { match_id })
    else {
        panic!("expected control_busy");
    };
    let acquire = format!(r#"{{"action":"acquire","matchId":"{match_id}"}}"#);
    let res = change_control(
        State(state.clone()),
        with_host(ADDR),
        Json::from_bytes(acquire.as_bytes()),
    )
    .await;
    assert_eq!(
        read_response(res).await,
        (
            StatusCode::CONFLICT,
            format!(r#"{{"reason":"control_busy","conflictId":"{conflict_id}"}}"#)
        )
    );
    assert_eq!(issue(old.clone()).await.status(), StatusCode::OK);
    let missing = format!(r#"{{"action":"take_over","matchId":"{match_id}"}}"#);
    assert!(Json::<Change>::from_bytes(missing.as_bytes()).is_err());
    let body =
        format!(r#"{{"action":"take_over","matchId":"{match_id}","conflictId":"{conflict_id}"}}"#);
    let takeover = || {
        change_control(
            State(state.clone()),
            with_host(ADDR),
            Json::from_bytes(body.as_bytes()),
        )
    };
    assert_eq!(takeover().await.status(), StatusCode::OK);
    assert_eq!(
        read_response(takeover().await).await,
        (StatusCode::CONFLICT, r#"{"reason":"control_lost"}"#.into())
    );
    let mut conflict = with_host(ADDR);
    conflict.insert("x-ra3-control", conflict_id.to_string().parse().unwrap());
    for headers in [old, conflict, with_host(ADDR)] {
        assert_eq!(
            read_response(issue(headers).await).await,
            (StatusCode::CONFLICT, r#"{"reason":"control_lost"}"#.into())
        );
    }
    assert!(
        state
            .game
            .snapshot()
            .is_ok_and(|snapshot| snapshot.sequence == 2)
    );
}
