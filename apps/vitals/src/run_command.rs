use crate::{
    client,
    runs::{State, Told},
};
use chrono::Utc;
use std::{
    io,
    path::Path,
    process::{self, Command, ExitStatus, Stdio},
};

pub struct Wanted {
    pub port: u16,
    pub id: String,
    pub is_kept: bool,
    pub gets_input: bool,
    pub name: Option<String>,
    pub kind: Option<String>,
    pub reference: Option<String>,
    pub command: Vec<String>,
}

const NOT_STARTED: i32 = 127;

pub fn new_id() -> String {
    format!("run-{}-{}", process::id(), Utc::now().timestamp_millis())
}

pub fn own_name(command: &[String]) -> Option<String> {
    let name = Path::new(command.first()?).file_stem()?;
    Some(name.to_string_lossy().into_owned())
}

pub fn run(wanted: Wanted) -> io::Result<i32> {
    let [program, args @ ..] = &wanted.command[..] else {
        return Err(io::Error::other("Say what to run: run -- <command>."));
    };
    let started = Told {
        id: wanted.id.clone(),
        name: wanted.name.or_else(|| own_name(&wanted.command)),
        kind: wanted.kind.or_else(|| Some("command".to_owned())),
        reference: wanted.reference,
        // Its own, so that it still answers for a command that is over at once.
        pid: Some(process::id()),
        ..Told::default()
    };
    let is_kept = wanted.is_kept && tell(wanted.port, &started);
    let mut command = Command::new(program);
    command.args(args);
    if !wanted.gets_input {
        command.stdin(Stdio::null());
    }
    let outcome = command.spawn().and_then(|mut child| {
        signals::leave_to(&child);
        child.wait()
    });
    let code = outcome.as_ref().map_or(NOT_STARTED, exit_code);
    if is_kept {
        let ended = Told {
            id: wanted.id,
            state: Some(State::Ended),
            exit_code: Some(code.into()),
            ..Told::default()
        };
        tell(wanted.port, &ended);
    }
    outcome.map(|_| code).map_err(|error| {
        io::Error::new(
            error.kind(),
            format!("{program} could not be started: {error}"),
        )
    })
}

fn tell(port: u16, told: &Told) -> bool {
    let body = serde_json::to_string(told).expect("a call has only plain values");
    match client::ask(port, "POST", "/v1/runs", &body) {
        Ok((200, _)) => true,
        Ok((_, answer)) => {
            client::say(format!("othrys-vitals did not keep this run: {answer}"));
            false
        }
        Err(_) => {
            client::say(format!(
                "othrys-vitals does not answer on port {port}, so this run is not kept."
            ));
            false
        }
    }
}

#[cfg(unix)]
fn exit_code(status: &ExitStatus) -> i32 {
    use std::os::unix::process::ExitStatusExt;
    let by_signal = status.signal().map(|signal| 128 + signal);
    status.code().or(by_signal).unwrap_or(1)
}

#[cfg(windows)]
fn exit_code(status: &ExitStatus) -> i32 {
    status.code().unwrap_or(1)
}

#[cfg(unix)]
mod signals {
    use std::{
        process::Child,
        sync::atomic::{AtomicI32, Ordering},
    };

    static CHILD: AtomicI32 = AtomicI32::new(0);

    extern "C" fn pass_on(signal: libc::c_int) {
        unsafe { libc::kill(CHILD.load(Ordering::Relaxed), signal) };
    }

    /// A terminal sends Ctrl+C to both; anything else reaches only this program.
    pub fn leave_to(child: &Child) {
        CHILD.store(child.id().cast_signed(), Ordering::Relaxed);
        let handler = pass_on as extern "C" fn(libc::c_int) as libc::sighandler_t;
        unsafe {
            libc::signal(libc::SIGINT, libc::SIG_IGN);
            libc::signal(libc::SIGTERM, handler);
            libc::signal(libc::SIGHUP, handler);
        }
    }
}

#[cfg(windows)]
mod signals {
    pub fn leave_to(_child: &std::process::Child) {
        let _a_second_handler_is_not_needed = ctrlc::set_handler(|| {});
    }
}
