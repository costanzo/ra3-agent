use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{Path, State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde::Serialize;
use uuid::Uuid;

use super::{
    control::{CameraFocus, MoveUnitCommand},
    hud,
    orders::{Error, Receipt},
    production, sound,
    telemetry::{MissingReason, Status},
    unit_command,
};
use crate::{
    commands::{CommandService, Failure, Input, Reason},
    runtime::ADDR,
    state::GameState,
};

#[derive(Clone)]
struct HttpState {
    game: Arc<GameState>,
    commands: CommandService,
}

#[derive(Serialize)]
struct NoSnapshot {
    reason: MissingReason,
}

pub fn router(game: Arc<GameState>, commands: CommandService) -> Router {
    Router::new()
        .route("/v1/status", get(status))
        .route("/v1/snapshot", get(snapshot))
        .route("/v1/map", get(match_map))
        .route("/v1/map/{match_id}/preview", get(map_preview))
        .route("/v1/camera", post(focus_camera))
        .route("/sound", get(get_sound).put(set_sound))
        .route("/v1/command", post(move_unit))
        .route("/v1/move", post(move_unit))
        .route("/v1/native-unit-command", post(order_native_unit))
        .route("/v1/build", post(order_production))
        .route("/v1/production", post(order_production))
        .route("/v1/hud-action", post(order_hud))
        .route("/v1/unit-command", post(order_unit))
        .with_state(HttpState { game, commands })
}

async fn status(
    State(state): State<HttpState>,
) -> ([(header::HeaderName, &'static str); 1], Json<Status>) {
    (
        [(header::CACHE_CONTROL, "no-store")],
        Json(state.game.status()),
    )
}

async fn snapshot(State(state): State<HttpState>) -> Response {
    let response = match state.game.snapshot() {
        Ok(snapshot) => Json(snapshot).into_response(),
        Err(reason) => {
            (StatusCode::SERVICE_UNAVAILABLE, Json(NoSnapshot { reason })).into_response()
        }
    };
    ([(header::CACHE_CONTROL, "no-store")], response).into_response()
}

async fn match_map(State(state): State<HttpState>) -> Response {
    let response = state.game.match_map().map_or_else(
        || StatusCode::NO_CONTENT.into_response(),
        |map| Json(map).into_response(),
    );
    ([(header::CACHE_CONTROL, "no-store")], response).into_response()
}

async fn map_preview(State(state): State<HttpState>, Path(match_id): Path<Uuid>) -> Response {
    let response = state.game.map_preview(match_id).map_or_else(
        || StatusCode::NO_CONTENT.into_response(),
        IntoResponse::into_response,
    );
    ([(header::CACHE_CONTROL, "no-store")], response).into_response()
}

async fn focus_camera(
    State(state): State<HttpState>,
    headers: HeaderMap,
    payload: Result<Json<CameraFocus>, JsonRejection>,
) -> Response {
    let result = if !is_local_host(&headers) {
        Err(Error::InvalidHost)
    } else if let Ok(Json(focus)) = payload {
        state.commands.focus_camera(focus).await
    } else {
        Err(Error::InvalidRequest)
    };
    command_result(result)
}

async fn get_sound(State(state): State<HttpState>) -> impl IntoResponse {
    (
        [(header::CACHE_CONTROL, "no-store")],
        Json(state.game.sound()),
    )
}

async fn set_sound(
    State(state): State<HttpState>,
    headers: HeaderMap,
    payload: Result<Json<sound::Settings>, JsonRejection>,
) -> Response {
    let result = if !is_local_host(&headers) {
        Err(sound::Error::InvalidHost)
    } else if let Ok(Json(settings)) = payload {
        state.commands.set_sound(settings).await
    } else {
        Err(sound::Error::InvalidRequest)
    };
    let response = match result {
        Ok(sound) => Json(sound).into_response(),
        Err(reason) => {
            let status = match reason {
                sound::Error::InvalidHost => StatusCode::FORBIDDEN,
                sound::Error::InvalidRequest => StatusCode::BAD_REQUEST,
                sound::Error::SessionChanged => StatusCode::CONFLICT,
                #[cfg(windows)]
                sound::Error::Busy => StatusCode::CONFLICT,
                sound::Error::Unavailable => StatusCode::SERVICE_UNAVAILABLE,
                #[cfg(windows)]
                sound::Error::WriteFailed => StatusCode::SERVICE_UNAVAILABLE,
            };
            (status, Json(SoundFailure { reason })).into_response()
        }
    };
    ([(header::CACHE_CONTROL, "no-store")], response).into_response()
}

#[derive(Serialize)]
struct SoundFailure {
    reason: sound::Error,
}

async fn move_unit(
    State(state): State<HttpState>,
    headers: HeaderMap,
    payload: Result<Json<MoveUnitCommand>, JsonRejection>,
) -> Response {
    execute(
        &state.commands,
        &headers,
        payload.map(|Json(command)| command.input()),
    )
    .await
}

async fn order_production(
    State(state): State<HttpState>,
    headers: HeaderMap,
    payload: Result<Json<production::Order>, JsonRejection>,
) -> Response {
    if !is_local_host(&headers) {
        return order_result(Err(Error::InvalidHost));
    }
    let Ok(Json(order)) = payload else {
        return order_result(Err(Error::InvalidRequest));
    };
    order_result(state.commands.order_production(order).await)
}

async fn order_native_unit(
    State(state): State<HttpState>,
    headers: HeaderMap,
    payload: Result<Json<unit_command::NativeOrder>, JsonRejection>,
) -> Response {
    execute(
        &state.commands,
        &headers,
        payload.map(|Json(order)| order.input()),
    )
    .await
}

async fn order_hud(
    State(state): State<HttpState>,
    headers: HeaderMap,
    payload: Result<Json<hud::Order>, JsonRejection>,
) -> Response {
    if !is_local_host(&headers) {
        return order_result(Err(Error::InvalidHost));
    }
    let Ok(Json(order)) = payload else {
        return order_result(Err(Error::InvalidRequest));
    };
    order_result(state.commands.order_hud(order).await)
}

async fn order_unit(
    State(state): State<HttpState>,
    headers: HeaderMap,
    payload: Result<Json<unit_command::Order>, JsonRejection>,
) -> Response {
    order_response(&headers, payload, |order| state.commands.order_unit(order))
}

fn order_response<T>(
    headers: &HeaderMap,
    payload: Result<Json<T>, JsonRejection>,
    apply: impl FnOnce(T) -> Result<Receipt, Error>,
) -> Response {
    let result = if !is_local_host(headers) {
        Err(Error::InvalidHost)
    } else if let Ok(Json(order)) = payload {
        apply(order)
    } else {
        Err(Error::InvalidRequest)
    };
    order_result(result)
}

fn order_result(result: Result<Receipt, Error>) -> Response {
    command_result(result)
}

fn command_result(result: Result<impl Serialize, Error>) -> Response {
    let response = match result {
        Ok(receipt) => Json(receipt).into_response(),
        Err(reason) => {
            let status = match reason {
                Error::InvalidHost => StatusCode::FORBIDDEN,
                Error::InvalidRequest => StatusCode::BAD_REQUEST,
                Error::InvalidPoint => StatusCode::BAD_REQUEST,
                Error::UnsupportedSource => StatusCode::NOT_IMPLEMENTED,
                #[cfg(windows)]
                Error::CommandUnavailable => StatusCode::SERVICE_UNAVAILABLE,
                #[cfg(windows)]
                Error::CommandUnconfirmed => StatusCode::BAD_GATEWAY,
                _ => StatusCode::CONFLICT,
            };
            (status, Json(OrderFailure { reason })).into_response()
        }
    };
    ([(header::CACHE_CONTROL, "no-store")], response).into_response()
}

#[derive(Serialize)]
struct OrderFailure {
    reason: Error,
}

async fn execute(
    commands: &CommandService,
    headers: &HeaderMap,
    payload: Result<(Uuid, Input), JsonRejection>,
) -> Response {
    let response = if !is_local_host(headers) {
        failure_response(Failure::new(Reason::InvalidHost))
    } else if let Ok((match_id, input)) = payload {
        match commands.execute(match_id, input).await {
            Ok(()) => StatusCode::NO_CONTENT.into_response(),
            Err(failure) => failure_response(failure),
        }
    } else {
        failure_response(Failure::new(Reason::InvalidRequest))
    };
    ([(header::CACHE_CONTROL, "no-store")], response).into_response()
}

fn is_local_host(headers: &HeaderMap) -> bool {
    // A loopback listener alone does not distinguish requests via a rebound browser hostname.
    headers.get(header::HOST).is_some_and(|host| host == ADDR)
}

fn failure_response(failure: Failure) -> Response {
    let status = match failure.reason {
        Reason::InvalidHost => StatusCode::FORBIDDEN,
        Reason::InvalidRequest => StatusCode::BAD_REQUEST,
        Reason::UnsupportedSource => StatusCode::NOT_IMPLEMENTED,
        #[cfg(windows)]
        Reason::MatchChanged
        | Reason::InputBusy
        | Reason::SnapshotUnavailable
        | Reason::UnitUnavailable
        | Reason::UnitContained
        | Reason::CommandUnsupportedMatch => StatusCode::CONFLICT,
        #[cfg(windows)]
        Reason::InvalidPoint | Reason::TargetUnavailable | Reason::CommandRejected => {
            StatusCode::UNPROCESSABLE_ENTITY
        }
        #[cfg(windows)]
        Reason::InputUnavailable | Reason::CommandUnavailable => StatusCode::SERVICE_UNAVAILABLE,
        #[cfg(windows)]
        Reason::CommandUnconfirmed => StatusCode::BAD_GATEWAY,
        #[cfg(windows)]
        Reason::NotContained | Reason::TechLocked => StatusCode::CONFLICT,
    };
    (status, Json(failure)).into_response()
}

#[cfg(test)]
mod camera_tests {
    use super::*;
    use crate::{api::telemetry::Source, commands::Controls, demo::DemoBackend};
    use axum::body::to_bytes;

    const FOCUS: &[u8] =
        br#"{"matchId":"00000000-0000-0000-0000-000000000000","target":{"x":42.5,"y":73.0}}"#;

    async fn request(state: HttpState, host: &str, body: &[u8]) -> (StatusCode, String) {
        let mut headers = HeaderMap::new();
        headers.insert(header::HOST, host.parse().unwrap());
        let response = focus_camera(State(state), headers, Json::from_bytes(body)).await;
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
            commands: CommandService::new(game.clone(), Controls::default(), Some(demo)),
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

    #[cfg(windows)]
    #[tokio::test]
    async fn camera_and_unit_can_be_in_flight_together_without_a_camera_backlog() {
        use crate::commands::Request;
        use ra3_agent_game::UnitOrder;

        let game = Arc::new(GameState::new(Source::Native));
        let (controls, mut requests) = Controls::native();
        let state = HttpState {
            commands: CommandService::new(game.clone(), controls.clone(), None),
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
                assert!(matches!(unit.input, Input::Unit { unit_id: 17, .. }));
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
}
