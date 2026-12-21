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
    hud, production, sound,
    telemetry::Status,
    unit_command,
};
use crate::{
    commands::{CommandService, Reason},
    runtime::ADDR,
    state::{
        GameState,
        control::{Change, Control},
    },
};

#[derive(Clone)]
struct HttpState {
    game: Arc<GameState>,
    commands: CommandService,
}

#[derive(Serialize)]
struct ErrorBody<R> {
    reason: R,
}

pub fn router(game: Arc<GameState>, commands: CommandService) -> Router {
    Router::new()
        .route("/v1/status", get(status))
        .route("/v1/snapshot", get(snapshot))
        .route("/v1/map", get(match_map))
        .route("/v1/map/{match_id}/preview", get(map_preview))
        .route("/v1/camera", post(focus_camera))
        .route("/sound", get(get_sound).put(set_sound))
        .route("/v1/control", post(change_control))
        .route("/v1/move", post(move_unit))
        .route("/v1/native-unit-command", post(order_native_unit))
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
            (StatusCode::SERVICE_UNAVAILABLE, Json(ErrorBody { reason })).into_response()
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
    command(&headers, payload, async |focus| {
        state.commands.focus_camera(focus).await.map(Json)
    })
    .await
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
    command(&headers, payload, async |settings| {
        state.commands.set_sound(settings).await.map(Json)
    })
    .await
}

async fn change_control(
    State(state): State<HttpState>,
    headers: HeaderMap,
    payload: Result<Json<Change>, JsonRejection>,
) -> Response {
    command(&headers, payload, async |change| {
        Ok(match state.game.change_control(change)? {
            Some(control) => Json(control).into_response(),
            None => StatusCode::NO_CONTENT.into_response(),
        })
    })
    .await
}

fn authorize(game: &GameState, headers: &HeaderMap, match_id: Uuid) -> Result<Control, Reason> {
    let lease_id = headers
        .get("x-ra3-control")
        .and_then(|id| id.to_str().ok()?.parse().ok())
        .ok_or(Reason::ControlLost)?;
    let control = Control { match_id, lease_id };
    game.check_control(control)?;
    Ok(control)
}

async fn move_unit(
    State(state): State<HttpState>,
    headers: HeaderMap,
    payload: Result<Json<MoveUnitCommand>, JsonRejection>,
) -> Response {
    command(&headers, payload, async |order| {
        let (match_id, input) = order.input();
        let control = authorize(&state.game, &headers, match_id)?;
        state.commands.execute(control, input).await?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

async fn order_native_unit(
    State(state): State<HttpState>,
    headers: HeaderMap,
    payload: Result<Json<unit_command::NativeOrder>, JsonRejection>,
) -> Response {
    command(&headers, payload, async |order| {
        let (match_id, input) = order.input();
        let control = authorize(&state.game, &headers, match_id)?;
        state.commands.execute(control, input).await?;
        Ok(StatusCode::NO_CONTENT)
    })
    .await
}

async fn order_production(
    State(state): State<HttpState>,
    headers: HeaderMap,
    payload: Result<Json<production::Order>, JsonRejection>,
) -> Response {
    command(&headers, payload, async |order| {
        let control = authorize(&state.game, &headers, order.match_id)?;
        state
            .commands
            .order_production(control, order)
            .await
            .map(Json)
    })
    .await
}

async fn order_hud(
    State(state): State<HttpState>,
    headers: HeaderMap,
    payload: Result<Json<hud::Order>, JsonRejection>,
) -> Response {
    command(&headers, payload, async |order| {
        let control = authorize(&state.game, &headers, order.match_id)?;
        state.commands.order_hud(control, order).await.map(Json)
    })
    .await
}

async fn order_unit(
    State(state): State<HttpState>,
    headers: HeaderMap,
    payload: Result<Json<unit_command::Order>, JsonRejection>,
) -> Response {
    command(&headers, payload, async |order| {
        authorize(&state.game, &headers, order.match_id)?;
        state.commands.order_unit(order).map(Json)
    })
    .await
}

async fn command<T, R: IntoResponse>(
    headers: &HeaderMap,
    payload: Result<Json<T>, JsonRejection>,
    apply: impl AsyncFnOnce(T) -> Result<R, Reason>,
) -> Response {
    // A loopback listener alone does not distinguish requests via a rebound browser hostname.
    let result = if !headers.get(header::HOST).is_some_and(|host| host == ADDR) {
        Err(Reason::InvalidHost)
    } else if let Ok(Json(order)) = payload {
        apply(order).await
    } else {
        Err(Reason::InvalidRequest)
    };
    let response = match result {
        Ok(reply) => reply.into_response(),
        Err(reason) => (failure_status(reason), Json(reason)).into_response(),
    };
    ([(header::CACHE_CONTROL, "no-store")], response).into_response()
}

fn failure_status(reason: Reason) -> StatusCode {
    match reason {
        Reason::InvalidHost => StatusCode::FORBIDDEN,
        Reason::InvalidRequest | Reason::InvalidPoint => StatusCode::BAD_REQUEST,
        Reason::UnsupportedSource => StatusCode::NOT_IMPLEMENTED,
        Reason::TargetUnavailable => StatusCode::UNPROCESSABLE_ENTITY,
        Reason::InputUnavailable | Reason::CommandUnavailable | Reason::SoundUnavailable => {
            StatusCode::SERVICE_UNAVAILABLE
        }
        #[cfg(windows)]
        Reason::SoundWriteFailed => StatusCode::SERVICE_UNAVAILABLE,
        Reason::CommandUnconfirmed => StatusCode::BAD_GATEWAY,
        _ => StatusCode::CONFLICT,
    }
}

#[cfg(test)]
mod tests;
