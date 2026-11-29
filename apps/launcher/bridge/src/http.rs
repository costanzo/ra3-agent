use std::sync::Arc;

use axum::{
    Json, Router,
    extract::{State, rejection::JsonRejection},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use ra3_agent_game::Click;
use serde::Serialize;
use uuid::Uuid;

use crate::{
    ADDR,
    control::{Build, Command, Controls, Failure, Reason},
    state::{GameState, MissingReason, Status},
};

#[derive(Clone)]
struct HttpState {
    game: Arc<GameState>,
    controls: Controls,
}

#[derive(Serialize)]
struct NoSnapshot {
    reason: MissingReason,
}

pub fn router(game: Arc<GameState>, controls: Controls) -> Router {
    Router::new()
        .route("/v1/status", get(status))
        .route("/v1/snapshot", get(snapshot))
        .route("/v1/command", post(command))
        .route("/v1/build", post(build))
        .with_state(HttpState { game, controls })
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

async fn command(
    State(state): State<HttpState>,
    headers: HeaderMap,
    payload: Result<Json<Command>, JsonRejection>,
) -> Response {
    execute(
        &state.controls,
        &headers,
        payload.map(|Json(command)| command.clicks()),
    )
    .await
}

async fn build(
    State(state): State<HttpState>,
    headers: HeaderMap,
    payload: Result<Json<Build>, JsonRejection>,
) -> Response {
    execute(
        &state.controls,
        &headers,
        payload.map(|Json(build)| build.clicks()),
    )
    .await
}

async fn execute(
    controls: &Controls,
    headers: &HeaderMap,
    payload: Result<(Uuid, Vec<Click>), JsonRejection>,
) -> Response {
    // A loopback listener alone does not distinguish requests via a rebound browser hostname.
    let response = if !headers.get(header::HOST).is_some_and(|host| host == ADDR) {
        failure_response(Failure::new(Reason::InvalidHost))
    } else if let Ok((match_id, clicks)) = payload {
        match controls.execute(match_id, clicks).await {
            Ok(()) => StatusCode::NO_CONTENT.into_response(),
            Err(failure) => failure_response(failure),
        }
    } else {
        failure_response(Failure::new(Reason::InvalidRequest))
    };
    ([(header::CACHE_CONTROL, "no-store")], response).into_response()
}

fn failure_response(failure: Failure) -> Response {
    let status = match failure.reason {
        Reason::InvalidHost => StatusCode::FORBIDDEN,
        Reason::InvalidRequest => StatusCode::BAD_REQUEST,
        Reason::UnsupportedSource => StatusCode::NOT_IMPLEMENTED,
        #[cfg(windows)]
        Reason::MatchChanged | Reason::GameNotForeground | Reason::InputBusy => {
            StatusCode::CONFLICT
        }
        #[cfg(windows)]
        Reason::InvalidPoint => StatusCode::UNPROCESSABLE_ENTITY,
        #[cfg(windows)]
        Reason::InputUnavailable | Reason::InputFailed => StatusCode::SERVICE_UNAVAILABLE,
    };
    (status, Json(failure)).into_response()
}
