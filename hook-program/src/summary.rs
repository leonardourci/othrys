use crate::report::Report;
use crate::set;
use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

const LAUNCHER_BUILD: &str = "dist";

#[derive(Deserialize)]
struct Start {
    source: Option<String>,
}

#[derive(Deserialize)]
struct ActiveBuild {
    directory: String,
}

/// Prints the project's open tasks, which the active build reads from the Titan's files.
pub fn print(installation: &str, report: &Report, payload: &[u8]) {
    let resumed = serde_json::from_slice::<Start>(payload)
        .is_ok_and(|start| start.source.as_deref() == Some("resume"));
    if resumed {
        return;
    }

    // A failed summary leaves the session without one; its output reaches the agent only when whole.
    let summary = Command::new(set("OTHRYS_NODE").unwrap_or_else(|| "node".into()))
        .arg(script(Path::new(installation)))
        .arg(&report.titan)
        .env("OTHRYS_HOME", &report.home)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output();
    if let Ok(summary) = summary.map(|output| (output.status.success(), output.stdout)) {
        if summary.0 {
            print!("{}", String::from_utf8_lossy(&summary.1));
        }
    }
}

fn script(installation: &Path) -> PathBuf {
    let build = std::fs::read(installation.join(LAUNCHER_BUILD).join("active-build.json"))
        .ok()
        .and_then(|text| serde_json::from_slice::<ActiveBuild>(&text).ok())
        .map_or(LAUNCHER_BUILD.into(), |active| active.directory);
    installation
        .join(build)
        .join("setup")
        .join("hook-context.js")
}
