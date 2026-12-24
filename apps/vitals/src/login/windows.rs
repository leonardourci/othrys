use super::run;
use std::{
    io,
    os::windows::{io::AsRawHandle, process::CommandExt},
    path::Path,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use sysinfo::{ProcessesToUpdate, System};
use windows::Win32::Foundation::{SetHandleInformation, HANDLE, HANDLE_FLAGS, HANDLE_FLAG_INHERIT};

pub const WHEN: &str = "It starts by itself when you sign in.";

const KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
const NAME: &str = "othrys-vitals";
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const PATIENCE: Duration = Duration::from_secs(10);

pub fn register(program: &Path) -> io::Result<()> {
    let command = format!(r#""{}" serve --background"#, program.display());
    run(Command::new("reg").args(["add", KEY, "/v", NAME, "/t", "REG_SZ", "/f", "/d", &command]))?;
    start_without_a_window(program)
}

pub fn remove(program: &Path) -> io::Result<()> {
    if run(Command::new("reg").args(["query", KEY, "/v", NAME])).is_ok() {
        run(Command::new("reg").args(["delete", KEY, "/v", NAME, "/f"]))?;
    }
    let started = Instant::now();
    while stop_running(program) {
        if started.elapsed() > PATIENCE {
            return Err(io::Error::other("Windows did not stop the program."));
        }
        thread::sleep(Duration::from_millis(100));
    }
    Ok(())
}

/// Whoever waits for this program's output would otherwise wait for the started one, too.
fn keep_own_output() {
    let handles = [
        io::stdin().as_raw_handle(),
        io::stdout().as_raw_handle(),
        io::stderr().as_raw_handle(),
    ];
    for handle in handles.into_iter().filter(|handle| !handle.is_null()) {
        let _console_handles_are_not_passed_on =
            unsafe { SetHandleInformation(HANDLE(handle), HANDLE_FLAG_INHERIT.0, HANDLE_FLAGS(0)) };
    }
}

pub fn start_without_a_window(program: &Path) -> io::Result<()> {
    keep_own_output();
    Command::new(program)
        .arg("serve")
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    Ok(())
}

/// Stops only processes started from exactly this file, and never this one.
fn stop_running(program: &Path) -> bool {
    let Ok(mut system) = System::new() else {
        return false;
    };
    system.refresh_processes(ProcessesToUpdate::All, true);
    let mut found = false;
    for (id, process) in system.processes() {
        if id.as_u32() != std::process::id() && process.exe() == Some(program) {
            process.kill();
            found = true;
        }
    }
    found
}
