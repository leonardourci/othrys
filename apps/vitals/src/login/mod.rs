#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

#[cfg(target_os = "linux")]
pub use linux::{register, remove, WHEN};
#[cfg(target_os = "macos")]
pub use macos::{register, remove, WHEN};
#[cfg(windows)]
pub use windows::{register, remove, start_without_a_window, WHEN};

use std::{
    io,
    process::{Command, Output},
};

fn run(command: &mut Command) -> io::Result<Output> {
    let output = command.output()?;
    if output.status.success() {
        return Ok(output);
    }
    let said = String::from_utf8_lossy(&output.stderr);
    let name = command.get_program().to_string_lossy();
    Err(io::Error::other(format!("{name} said: {}", said.trim())))
}
