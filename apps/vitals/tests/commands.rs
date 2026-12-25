use std::{
    io::{self, PipeWriter},
    process::{Command, Output},
};

fn vitals(args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_othrys-vitals"))
        .args(args)
        .output()
        .unwrap()
}

fn text(output: &Output) -> String {
    String::from_utf8(output.stdout.clone()).unwrap()
}

#[test]
fn now_answers_with_json() {
    let output = vitals(&["now", "--json"]);
    assert!(output.status.success());
    let reading: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    let each = reading["cores"]["each"].as_array().unwrap();
    let usable = std::thread::available_parallelism().unwrap().get();
    assert_eq!(reading["version"], env!("CARGO_PKG_VERSION"));
    assert_eq!(reading["cores"]["total"], each.len());
    assert!(each.len() >= usable);
    for space in ["memory", "disk"] {
        let bytes = |name: &str| reading[space][name].as_u64().unwrap();
        assert!(bytes("usedBytes") > 0);
        assert!(bytes("usedBytes") <= bytes("totalBytes"));
    }
    if cfg!(target_os = "macos") {
        assert!(["normal", "warm", "hot"].contains(&reading["heat"]["state"].as_str().unwrap()));
    }
}

#[test]
fn no_command_answers_now_as_text() {
    let output = vitals(&[]);
    assert!(output.status.success());
    let text = text(&output);
    let says = |label: &str| text.lines().any(|line| line.starts_with(label));
    assert!(says("Cores ") || says("Threads "), "{text}");
    assert!(says("Heat ") && says("Memory "), "{text}");
}

#[test]
fn an_unknown_command_fails_and_shows_the_help() {
    let output = vitals(&["later"]);
    assert_eq!(output.status.code(), Some(2));
    let error = String::from_utf8(output.stderr).unwrap();
    assert!(error.contains("Unknown command: later"));
    assert!(error.contains("Usage: othrys-vitals"));
}

fn nobody_reads() -> PipeWriter {
    let (_reader, writer) = io::pipe().unwrap();
    writer
}

#[test]
fn a_reader_that_stops_early_ends_a_command_quietly() {
    let home = tempfile::tempdir().unwrap();
    for args in [&["--help"][..], &["now"], &["runs", "--json"]] {
        let output = Command::new(env!("CARGO_BIN_EXE_othrys-vitals"))
            .args(args)
            .env("OTHRYS_VITALS_HOME", home.path())
            .stdout(nobody_reads())
            .output()
            .unwrap();
        let error = String::from_utf8(output.stderr).unwrap();
        assert!(output.status.success(), "{args:?}: {error}");
        assert_eq!(error, "", "{args:?}");
    }
}

#[test]
fn a_failure_that_nobody_reads_keeps_its_exit_code() {
    for (args, code) in [(&["later"][..], 2), (&["run", "--unknown"], 127)] {
        let status = Command::new(env!("CARGO_BIN_EXE_othrys-vitals"))
            .args(args)
            .stderr(nobody_reads())
            .status()
            .unwrap();
        assert_eq!(status.code(), Some(code), "{args:?}");
    }
}
