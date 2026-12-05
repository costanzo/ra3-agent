pub mod abi;
mod api;
mod commands;
mod demo;
#[cfg(windows)]
mod native;
mod runtime;
mod state;

use abi::{RunBridge, StopRequested};
use std::panic;

const _: RunBridge = ra3_agent_bridge_run_v1;

#[unsafe(no_mangle)]
pub extern "C" fn ra3_agent_bridge_run_v1(mode: u32, stopped: StopRequested) -> i32 {
    match panic::catch_unwind(|| runtime::run(mode, stopped)) {
        Ok(Ok(())) => 0,
        Ok(Err(error)) => {
            eprintln!("{error}");
            1
        }
        Err(_) => 2,
    }
}
