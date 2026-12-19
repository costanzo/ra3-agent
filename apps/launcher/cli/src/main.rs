use std::{
    env,
    error::Error,
    path::PathBuf,
    process::ExitCode,
    sync::atomic::{AtomicBool, Ordering},
};

use libloading::{Library, Symbol};
use ra3_agent_bridge::abi::{LIBRARY_NAME, MODE_DEMO, MODE_NATIVE, RUN_SYMBOL, RunBridge};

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
        None | Some("--native") => MODE_NATIVE,
        Some("--demo") => MODE_DEMO,
        Some("--help" | "-h") => {
            println!("Usage: ra3-agent-launcher [--native | --demo | --print-home]");
            return Ok(());
        }
        Some("--print-home") if args.next().is_none() => {
            println!("{}", agent_home()?.display());
            return Ok(());
        }
        Some(other) => return Err(format!("unknown option {other}; run with --help").into()),
    };
    if let Some(extra) = args.next() {
        return Err(format!("unexpected argument {extra}; run with --help").into());
    }

    let library_path =
        env::current_exe()?.with_file_name(libloading::library_filename(LIBRARY_NAME));
    let library = unsafe { Library::new(&library_path) }.map_err(|error| {
        format!(
            "could not load {}: {error}; build the entire workspace",
            library_path.display()
        )
    })?;
    // The launcher and its adjacent bridge are built from this workspace.
    // The bridge blocks until its server and capture task have both shut down.
    let start: Symbol<'_, RunBridge> = unsafe { library.get(RUN_SYMBOL)? };
    ctrlc::set_handler(|| STOPPING.store(true, Ordering::Relaxed))?;
    match start(mode, is_stopping) {
        0 => Ok(()),
        status => Err(format!("bridge exited with status {status}").into()),
    }
}

// Same convention as scripts/app-paths.mjs. Querying it never starts the Bridge.
fn agent_home() -> Result<PathBuf, Box<dyn Error>> {
    if let Some(value) = env::var_os("RA3_AGENT_HOME").filter(|s| !s.is_empty()) {
        let path = PathBuf::from(value);
        if !path.is_absolute() {
            return Err("RA3_AGENT_HOME requires an absolute path".into());
        }
        return Ok(std::path::absolute(path)?);
    }
    Ok(env::home_dir()
        .ok_or("cannot determine the home directory")?
        .join(".ra3-agent"))
}
