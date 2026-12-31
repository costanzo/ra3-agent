use crate::{
    api::telemetry::Source, commands::CommandService, demo::DemoBackend, state::GameState,
};
use std::{error::Error, sync::Arc, time::Duration};
use tokio::{net::TcpListener, runtime::Builder, time::sleep};

pub(crate) const ADDR: &str = "127.0.0.1:38133";
pub(crate) const CAPTURE_INTERVAL: Duration = Duration::from_millis(100);

/// Serve a single launcher session until the caller requests shutdown.
pub fn run(source: Source, stopped: fn() -> bool) -> Result<(), Box<dyn Error>> {
    ra3_agent_game::initialize_catalog()?;
    Builder::new_current_thread()
        .enable_all()
        .build()?
        .block_on(serve(source, stopped))
}

async fn serve(source: Source, stopped: fn() -> bool) -> Result<(), Box<dyn Error>> {
    let listener = TcpListener::bind(ADDR)
        .await
        .map_err(|error| format!("cannot listen on {ADDR}: {error}"))?;
    let state = Arc::new(GameState::new(source));
    let (commands, mut capture) = match source {
        #[cfg(windows)]
        Source::Native => {
            let (controls, requests) = crate::commands::Controls::native();
            let capture = tokio::spawn(crate::native::runtime::run(Arc::clone(&state), requests));
            (
                CommandService::native(Arc::clone(&state), controls),
                capture,
            )
        }
        #[cfg(not(windows))]
        Source::Native => (
            CommandService::unavailable(),
            tokio::spawn(std::future::pending::<()>()),
        ),
        Source::Demo => {
            let demo = Arc::new(DemoBackend::new(Arc::clone(&state)));
            let capture = tokio::spawn(crate::demo::capture::run(
                Arc::clone(&state),
                Arc::clone(&demo),
            ));
            (CommandService::demo(demo), capture)
        }
    };
    println!("RA3 Agent bridge listening at http://{ADDR}");
    let server = axum::serve(listener, crate::api::router(state.clone(), commands))
        .with_graceful_shutdown(async move {
            while !stopped() {
                sleep(Duration::from_millis(100)).await;
            }
            // Long-lived responses must end before axum can finish draining connections.
            state.stop_events();
        });

    tokio::select! {
        result = server => {
            capture.abort();
            let _ = capture.await;
            Ok(result?)
        }
        result = &mut capture => {
            result?;
            Err("game capture stopped".into())
        }
    }
}
