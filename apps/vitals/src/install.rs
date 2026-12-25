use crate::{
    client,
    home::{self, Home},
    login, serve,
};
use std::{
    env, fs, io,
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant},
};

const FOLDER: &str = "bin";
const PATIENCE: Duration = Duration::from_secs(20);
const EVERY: Duration = Duration::from_millis(200);

fn program(home: &Home) -> PathBuf {
    let name = format!("{}{}", env!("CARGO_PKG_NAME"), env::consts::EXE_SUFFIX);
    home.path(FOLDER).join(name)
}

pub fn install(home: &Home) -> io::Result<String> {
    let program = program(home);
    let running = env::current_exe()?.canonicalize()?;
    let is_installed_one = program
        .canonicalize()
        .is_ok_and(|program| program == running);
    login::remove(&program)?;
    if answers() {
        return Err(io::Error::other(format!(
            "Port {} already has an answer. Stop the program that uses it first.",
            serve::PORT
        )));
    }
    if !is_installed_one {
        home.create_private(FOLDER)?;
        let unfinished = program.with_extension("tmp");
        fs::copy(&running, &unfinished)?;
        fs::rename(&unfinished, &program)?;
    }
    login::register(&program)?;
    let started = Instant::now();
    while !answers() {
        if started.elapsed() > PATIENCE {
            return Err(io::Error::other(
                "It is installed but does not answer. `othrys-vitals logs` may say why.",
            ));
        }
        thread::sleep(EVERY);
    }
    Ok(format!(
        "othrys-vitals {} is installed and running at http://127.0.0.1:{}.\n{}\nThe program is {}. Take it away again with its uninstall command.\n",
        env!("CARGO_PKG_VERSION"),
        serve::PORT,
        login::WHEN,
        program.display()
    ))
}

pub fn uninstall(home: &Home) -> io::Result<String> {
    let program = program(home);
    login::remove(&program)?;
    take_away(&program)?;
    Ok(format!(
        "othrys-vitals is stopped and no longer starts by itself. Its history is still in {}.\n",
        home.path("").display()
    ))
}

fn take_away(program: &Path) -> io::Result<()> {
    match home::remove(program) {
        Err(error) if cfg!(windows) && error.kind() == io::ErrorKind::PermissionDenied => {
            move_to_temp_folder(program)
        }
        removed => removed,
    }
}

fn move_to_temp_folder(program: &Path) -> io::Result<()> {
    let name = format!("{}-{}.exe", env!("CARGO_PKG_NAME"), std::process::id());
    fs::rename(program, env::temp_dir().join(name))
}

pub fn answers() -> bool {
    client::ask(serve::PORT, "GET", "/", "")
        .is_ok_and(|(_, answer)| answer.contains(env!("CARGO_PKG_NAME")))
}
