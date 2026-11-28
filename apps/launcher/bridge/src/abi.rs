//! Shared definitions for the entry point loaded by the launcher.

pub const LIBRARY_NAME: &str = "ra3_agent_bridge";
pub const RUN_SYMBOL: &[u8] = b"ra3_agent_bridge_run_v1";
pub const MODE_NATIVE: u32 = 0;
pub const MODE_DEMO: u32 = 1;

pub type StopRequested = extern "C" fn() -> u32;
pub type RunBridge = extern "C" fn(mode: u32, stopped: StopRequested) -> i32;
