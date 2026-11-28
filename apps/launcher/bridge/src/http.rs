use std::sync::Arc;

use axum::{
    Json, Router,
    extract::State,
    http::{StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use serde::Serialize;

use crate::state::{GameState, MissingReason, Status};

#[derive(Serialize)]
struct NoSnapshot {
    reason: MissingReason,
}

pub fn router(state: Arc<GameState>) -> Router {
    Router::new()
        .route("/v1/status", get(status))
        .route("/v1/snapshot", get(snapshot))
        .with_state(state)
}

async fn status(
    State(state): State<Arc<GameState>>,
) -> ([(header::HeaderName, &'static str); 1], Json<Status>) {
    ([(header::CACHE_CONTROL, "no-store")], Json(state.status()))
}

async fn snapshot(State(state): State<Arc<GameState>>) -> Response {
    let response = match state.snapshot() {
        Ok(snapshot) => Json(snapshot).into_response(),
        Err(reason) => {
            (StatusCode::SERVICE_UNAVAILABLE, Json(NoSnapshot { reason })).into_response()
        }
    };
    ([(header::CACHE_CONTROL, "no-store")], response).into_response()
}
