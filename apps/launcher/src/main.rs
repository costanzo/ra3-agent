use std::{
    env,
    error::Error,
    process::ExitCode,
    sync::atomic::{AtomicBool, Ordering},
};

use libloading::{Library, Symbol};

static STOPPING: AtomicBool = AtomicBool::new(false);

extern "C" fn is_stopping() -> u32 {
    u32::from(STOPPING.load(Ordering::Relaxed))
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("RA3 Agent: {error}");
            ExitCode::FAILURE
        }
    }
}

fn run() -> Result<(), Box<dyn Error>> {
    let mut args = env::args().skip(1);
    let mode = match args.next().as_deref() {
        None | Some("--native") => 0,
        Some("--demo") => 1,
        Some("--help" | "-h") => {
            println!("Usage: ra3-agent-launcher [--native | --demo]");
            return Ok(());
        }
        Some(other) => return Err(format!("unknown option {other}; run with --help").into()),
    };
    if let Some(extra) = args.next() {
        return Err(format!("unexpected argument {extra}; run with --help").into());
    }

    let library_path =
        env::current_exe()?.with_file_name(libloading::library_filename("ra3_agent_bridge"));
    let library = unsafe { Library::new(&library_path) }.map_err(|error| {
        format!(
            "could not load {}: {error}; build the entire workspace",
            library_path.display()
        )
    })?;
    // The launcher and its adjacent bridge are built from this workspace.
    // The bridge blocks until its server and capture task have both shut down.
    type RunBridge = extern "C" fn(u32, extern "C" fn() -> u32) -> i32;
    let start: Symbol<'_, RunBridge> = unsafe { library.get(b"ra3_agent_bridge_run_v1")? };
    ctrlc::set_handler(|| STOPPING.store(true, Ordering::Relaxed))?;
    match start(mode, is_stopping) {
        0 => Ok(()),
        status => Err(format!("bridge exited with status {status}").into()),
    }
}
