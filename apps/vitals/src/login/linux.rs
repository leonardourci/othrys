use super::run;
use crate::home;
use std::{
    env, fs, io,
    path::{Path, PathBuf},
    process::Command,
};

pub const WHEN: &str = "It starts by itself when you sign in. To start it with the computer, before anybody signs in, run: loginctl enable-linger";

const UNIT: &str = "othrys-vitals.service";

pub fn register(program: &Path) -> io::Result<()> {
    let file = file()?;
    fs::create_dir_all(file.parent().unwrap_or(&file))?;
    fs::write(&file, unit(program))?;
    systemctl(&["daemon-reload"])?;
    systemctl(&["enable", "--now", UNIT])
}

pub fn remove(_program: &Path) -> io::Result<()> {
    let file = file()?;
    if !file.exists() {
        return Ok(());
    }
    systemctl(&["disable", "--now", UNIT])?;
    home::remove(&file)?;
    systemctl(&["daemon-reload"])
}

fn systemctl(args: &[&str]) -> io::Result<()> {
    run(Command::new("systemctl").arg("--user").args(args))?;
    Ok(())
}

fn file() -> io::Result<PathBuf> {
    let settings = env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| Some(env::home_dir()?.join(".config")))
        .ok_or(io::ErrorKind::NotFound)?;
    Ok(settings.join("systemd/user").join(UNIT))
}

fn unit(program: &Path) -> String {
    let program = program
        .to_string_lossy()
        .replace('\\', r"\\")
        .replace('"', r#"\""#)
        .replace('%', "%%")
        .replace('$', "$$");
    format!(
        r#"[Unit]
Description=othrys-vitals, says how this computer is doing

[Service]
ExecStart="{program}" serve
Restart=on-failure
RestartSec=60
Nice=19

[Install]
WantedBy=default.target
"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_with_special_letters_stays_one_word() {
        let unit = unit(Path::new(r#"/home/a "b" 50%$/othrys-vitals"#));
        assert!(unit.contains(r#"ExecStart="/home/a \"b\" 50%%$$/othrys-vitals" serve"#));
    }
}
