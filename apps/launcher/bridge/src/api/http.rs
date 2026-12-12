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
    control::{Build, Command, MoveUnitCommand},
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
        .route("/sound", get(get_sound).put(set_sound))
        .route("/v1/command", post(command))
        .route("/v1/move", post(move_unit))
        .route("/v1/native-unit-command", post(order_native_unit))
        .route("/v1/build", post(build))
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

async fn command(
    State(state): State<HttpState>,
    headers: HeaderMap,
    payload: Result<Json<Command>, JsonRejection>,
) -> Response {
    execute(
        &state.commands,
        &headers,
        payload.map(|Json(command)| command.input()),
    )
    .await
}

async fn build(
    State(state): State<HttpState>,
    headers: HeaderMap,
    payload: Result<Json<Build>, JsonRejection>,
) -> Response {
    execute(
        &state.commands,
        &headers,
        payload.map(|Json(build)| build.input()),
    )
    .await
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
        | Reason::GameNotForeground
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
        Reason::InputUnavailable | Reason::InputFailed | Reason::CommandUnavailable => {
            StatusCode::SERVICE_UNAVAILABLE
        }
        #[cfg(windows)]
        Reason::CommandUnconfirmed => StatusCode::BAD_GATEWAY,
        #[cfg(windows)]
        Reason::ProtocolUnavailable | Reason::NotContained | Reason::TechLocked => {
            StatusCode::CONFLICT
        }
    };
    (status, Json(failure)).into_response()
}
