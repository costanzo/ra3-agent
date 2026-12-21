use std::{
    env,
    error::Error,
    ffi::OsStr,
    io,
    path::PathBuf,
    process::ExitCode,
    sync::atomic::{AtomicBool, Ordering},
    thread,
};

use ra3_agent_bridge::Mode;

static STOPPING: AtomicBool = AtomicBool::new(false);

fn request_stop() {
    STOPPING.store(true, Ordering::Relaxed);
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

fn desktop_mode(value: Option<&OsStr>) -> Result<Mode, &'static str> {
    match value {
        Some(mode) if mode == "native" => Ok(Mode::Native),
        Some(mode) if mode == "demo" => Ok(Mode::Demo),
        _ => Err("RA3_AGENT_DESKTOP_MODE must be native or demo"),
    }
}

fn run() -> Result<(), Box<dyn Error>> {
    let mut args = env::args().skip(1);
    let (mode, managed) = match args.next().as_deref() {
        None | Some("--native") => (Mode::Native, false),
        Some("--demo") => (Mode::Demo, false),
        #[cfg(windows)]
        Some("--dock-game") => {
            let pid = args.next().ok_or("missing game pid")?.parse::<u32>()?;
            if args.next().is_some() {
                return Err("unexpected dock argument".into());
            }
            return dock_game(pid);
        }
        Some("--desktop") => (
            desktop_mode(env::var_os("RA3_AGENT_DESKTOP_MODE").as_deref())?,
            true,
        ),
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

    ctrlc::set_handler(request_stop)?;
    if managed {
        // Electron owns the write end. EOF also covers an unexpected parent exit.
        thread::Builder::new().name("desktop".into()).spawn(|| {
            let _ = io::copy(&mut io::stdin().lock(), &mut io::sink());
            request_stop();
        })?;
    }
    ra3_agent_bridge::run(mode, || STOPPING.load(Ordering::Relaxed))
}

// Private, lifetime-bound pipe. This mode never starts a second Bridge.
#[cfg(windows)]
fn dock_game(pid: u32) -> Result<(), Box<dyn Error>> {
    use std::io::{BufRead, Write};
    let mut game = ra3_agent_game::DockedGame::open(pid)?;
    let mut output = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        match line?.as_str() {
            "poll" => (),
            "attach" => game.attach()?,
            "raise" => game.raise()?,
            "minimize" => game.minimize(true)?,
            "restore" => game.minimize(false)?,
            _ => return Err("invalid dock command".into()),
        }
        if let Some(layout) = game.layout()? {
            let [x, y, w, h] = layout.work_area;
            writeln!(
                output,
                "window {x} {y} {w} {h} {} {} {}",
                layout.width,
                layout.height,
                u8::from(layout.foreground)
            )?;
        } else {
            writeln!(output, "minimized")?;
        }
        output.flush()?;
    }
    Ok(())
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn desktop_launch_requires_an_explicit_mode() {
        assert!(desktop_mode(None).is_err());
    }

    #[test]
    fn desktop_selection_maps_to_bridge_mode() {
        assert!(matches!(
            desktop_mode(Some(OsStr::new("native"))),
            Ok(Mode::Native)
        ));
        assert!(matches!(
            desktop_mode(Some(OsStr::new("demo"))),
            Ok(Mode::Demo)
        ));
    }

    #[test]
    fn invalid_desktop_selection_does_not_fall_back_to_native() {
        for value in ["", "Demo", "--demo", "unknown"] {
            assert!(desktop_mode(Some(OsStr::new(value))).is_err());
        }
    }
}
