use crate::{
    abi::{MODE_DEMO, MODE_NATIVE, StopRequested},
    api::telemetry::Source,
    commands::{CommandService, Controls},
    demo::DemoBackend,
    state::GameState,
};
use std::{error::Error, sync::Arc, time::Duration};
use tokio::{net::TcpListener, runtime::Builder, time::sleep};

pub(crate) const ADDR: &str = "127.0.0.1:38133";
pub(crate) const CAPTURE_INTERVAL: Duration = Duration::from_millis(500);

pub(crate) fn run(mode: u32, stopped: StopRequested) -> Result<(), Box<dyn Error>> {
    let source = match mode {
        MODE_NATIVE => Source::Native,
        MODE_DEMO => Source::Demo,
        _ => return Err("invalid bridge capture mode".into()),
    };
    Builder::new_current_thread()
        .enable_all()
        .build()?
        .block_on(serve(source, stopped))
}

async fn serve(source: Source, stopped: StopRequested) -> Result<(), Box<dyn Error>> {
    let listener = TcpListener::bind(ADDR)
        .await
        .map_err(|error| format!("cannot listen on {ADDR}: {error}"))?;
    let state = Arc::new(GameState::new(source));
    let demo = (source == Source::Demo).then(|| Arc::new(DemoBackend::new(Arc::clone(&state))));
    let (controls, mut capture) = match source {
        #[cfg(windows)]
        Source::Native => {
            let (controls, requests) = Controls::native();
            let capture = tokio::spawn(crate::native::runtime::run(Arc::clone(&state), requests));
            (controls, capture)
        }
        #[cfg(not(windows))]
        Source::Native => (
            Controls::default(),
            tokio::spawn(std::future::pending::<()>()),
        ),
        Source::Demo => (
            Controls::default(),
            tokio::spawn(crate::demo::capture::run(
                Arc::clone(&state),
                Arc::clone(demo.as_ref().expect("demo backend")),
            )),
        ),
    };
    println!("RA3 Agent bridge listening at http://{ADDR}");
    let server = axum::serve(
        listener,
        crate::api::router(
            Arc::clone(&state),
            CommandService::new(state, controls, demo),
        ),
    )
    .with_graceful_shutdown(async move {
        while stopped() == 0 {
            sleep(Duration::from_millis(100)).await;
        }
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
