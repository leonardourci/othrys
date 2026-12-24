//! Runs the built program on the computer the tests run on.

use std::process::{Command, Output};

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
    // A container's processor limit can make this fewer than the computer has.
    let usable = std::thread::available_parallelism().unwrap().get();
    assert_eq!(reading["version"], env!("CARGO_PKG_VERSION"));
    assert_eq!(reading["cores"]["total"], each.len());
    assert!(each.len() >= usable);
    for space in ["memory", "disk"] {
        let bytes = |name: &str| reading[space][name].as_u64().unwrap();
        assert!(bytes("usedBytes") > 0);
        assert!(bytes("usedBytes") < bytes("totalBytes"));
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
    let labels: Vec<&str> = text
        .lines()
        .skip(1)
        .filter_map(|line| line.split_whitespace().next())
        .collect();
    assert!(["Cores", "Threads"].contains(&labels[0]));
    assert_eq!(labels[1..4], ["Heat", "Memory", "Disk"]);
}

#[test]
fn an_unknown_command_fails_and_shows_the_help() {
    let output = vitals(&["later"]);
    assert_eq!(output.status.code(), Some(2));
    let error = String::from_utf8(output.stderr).unwrap();
    assert!(error.contains("Unknown command: later"));
    assert!(error.contains("Usage: othrys-vitals"));
}
