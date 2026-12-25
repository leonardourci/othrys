use crate::{
    home::{self, Home},
    login, serve,
};
use std::{
    env, fs, io,
    io::{Read, Write},
    net::{Ipv4Addr, TcpStream},
    path::PathBuf,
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
    home::remove(&program)?;
    Ok(format!(
        "othrys-vitals is stopped and no longer starts by itself. Its history is still in {}.\n",
        home.path("").display()
    ))
}

fn answers() -> bool {
    ask().is_ok_and(|answer| answer.contains(env!("CARGO_PKG_NAME")))
}

fn ask() -> io::Result<String> {
    let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, serve::PORT))?;
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    stream.write_all(b"GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")?;
    let mut answer = String::new();
    stream.read_to_string(&mut answer)?;
    Ok(answer)
}
