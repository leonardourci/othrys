use super::run;
use crate::home;
use std::{
    env, fs, io,
    path::{Path, PathBuf},
    process::Command,
    thread,
    time::{Duration, Instant},
};

pub const WHEN: &str = "It starts by itself when you sign in.";

const LABEL: &str = "local.othrys.vitals";
const PATIENCE: Duration = Duration::from_secs(10);

pub fn register(program: &Path) -> io::Result<()> {
    let file = file()?;
    fs::create_dir_all(file.parent().unwrap_or(&file))?;
    fs::write(&file, job(program))?;
    run(Command::new("launchctl")
        .args(["bootstrap", &domain()])
        .arg(&file))?;
    Ok(())
}

pub fn remove(_program: &Path) -> io::Result<()> {
    let target = format!("{}/{LABEL}", domain());
    let is_loaded = || run(Command::new("launchctl").args(["print", &target])).is_ok();
    if is_loaded() {
        run(Command::new("launchctl").args(["bootout", &target]))?;
    }
    let started = Instant::now();
    while is_loaded() {
        if started.elapsed() > PATIENCE {
            return Err(io::Error::other("launchctl did not stop the program."));
        }
        thread::sleep(Duration::from_millis(100));
    }
    home::remove(&file()?)
}

fn domain() -> String {
    format!("gui/{}", unsafe { libc::getuid() })
}

fn file() -> io::Result<PathBuf> {
    let home = env::home_dir().ok_or(io::ErrorKind::NotFound)?;
    Ok(home.join(format!("Library/LaunchAgents/{LABEL}.plist")))
}

fn job(program: &Path) -> String {
    let program = program
        .to_string_lossy()
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>{LABEL}</string>
<key>ProgramArguments</key><array><string>{program}</string><string>serve</string></array>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>60</integer>
<key>ProcessType</key><string>Interactive</string>
</dict></plist>
"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_with_special_letters_keeps_the_job_readable() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("job.plist");
        fs::write(&file, job(Path::new("/Users/a & <b>/othrys-vitals"))).unwrap();
        let first = Command::new("plutil")
            .args(["-extract", "ProgramArguments.0", "raw"])
            .arg(&file)
            .output()
            .unwrap();
        assert_eq!(first.stdout, b"/Users/a & <b>/othrys-vitals\n");
    }
}
