pub mod abi;
mod capture;
mod control;
mod demo_production;
mod demo_units;
mod http;
#[cfg(windows)]
mod native_capture;
mod orders;
mod production;
mod sound;
mod state;
mod unit_command;

use std::{error::Error, panic, sync::Arc, time::Duration};

use abi::{MODE_DEMO, MODE_NATIVE, RunBridge, StopRequested};
use state::{GameState, Source};
use tokio::{net::TcpListener, runtime::Builder, time::sleep};

const ADDR: &str = "127.0.0.1:38133";

const _: RunBridge = ra3_agent_bridge_run_v1;

#[unsafe(no_mangle)]
pub extern "C" fn ra3_agent_bridge_run_v1(mode: u32, stopped: StopRequested) -> i32 {
    match panic::catch_unwind(|| run(mode, stopped)) {
        Ok(Ok(())) => 0,
        Ok(Err(error)) => {
            eprintln!("{error}");
            1
        }
        Err(_) => 2,
    }
}

fn run(mode: u32, stopped: StopRequested) -> Result<(), Box<dyn Error>> {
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
    let (controls, mut capture) = match source {
        #[cfg(windows)]
        Source::Native => {
            let (controls, requests) = control::Controls::native();
            let capture = tokio::spawn(native_capture::run(Arc::clone(&state), requests));
            (controls, capture)
        }
        #[cfg(not(windows))]
        Source::Native => (
            control::Controls::default(),
            tokio::spawn(std::future::pending::<()>()),
        ),
        Source::Demo => (
            control::Controls::default(),
            tokio::spawn(capture::demo(Arc::clone(&state))),
        ),
    };
    println!("RA3 Agent bridge listening at http://{ADDR}");
    let server =
        axum::serve(listener, http::router(state, controls)).with_graceful_shutdown(async move {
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
