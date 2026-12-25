#![cfg(feature = "engine")]
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader},
    process::{Child, Command, Stdio},
    time::Duration,
};

struct Running(Child);
impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[tokio::test]
async fn a_failed_native_load_returns_only_its_private_frame() {
    let cache = tempfile::tempdir().unwrap();
    let mut child = tokio::process::Command::new(env!("CARGO_BIN_EXE_othrys-voice-server"))
        .arg("--engine-worker")
        .arg(cache.path().join("missing.gguf"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let input = child.stdin.take().unwrap();
    let output = tokio::time::timeout(Duration::from_secs(20), child.wait_with_output())
        .await
        .unwrap()
        .unwrap();
    drop(input);
    assert!(!output.status.success());
    assert!(output.stderr.is_empty());
    assert!(output.stdout.len() >= 4);
    let size = u32::from_le_bytes(output.stdout[..4].try_into().unwrap()) as usize;
    assert_eq!(output.stdout.len(), size + 4);
    let response: Value = serde_json::from_slice(&output.stdout[4..]).unwrap();
    assert_eq!(response["error"], "model load failed");
}

fn start(cache: &std::path::Path, options: &[&str]) -> (Running, String) {
    let mut process = Command::new(env!("CARGO_BIN_EXE_othrys-voice-server"))
        .args(["--port", "0"])
        .args(options)
        .env("HF_HUB_CACHE", cache)
        .env("HOME", cache)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let output = process.stdout.take().unwrap();
    let running = Running(process);
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut line = String::new();
        BufReader::new(output).read_line(&mut line).unwrap();
        sender.send(line).unwrap();
    });
    let ready: Value =
        serde_json::from_str(&receiver.recv_timeout(Duration::from_secs(20)).unwrap()).unwrap();
    (running, ready["url"].as_str().unwrap().to_owned())
}

fn command(cache: &std::path::Path, arguments: &[&str]) -> std::process::Output {
    Command::new(env!("CARGO_BIN_EXE_othrys-voice-server"))
        .args(arguments)
        .env("HF_HUB_CACHE", cache)
        .env("HOME", cache)
        .output()
        .unwrap()
}

#[test]
fn commands_answer_people_in_text_and_agents_in_json() {
    let cache = tempfile::tempdir().unwrap();
    let recording = cache.path().join("recording.wav");
    std::fs::write(&recording, b"audio").unwrap();
    let recording = recording.to_str().unwrap();

    let status = command(cache.path(), &["status"]);
    assert!(status.status.success());
    let text = String::from_utf8(status.stdout).unwrap();
    assert!(text.contains("not downloaded, 2.35 GB"), "{text}");
    let status = command(cache.path(), &["status", "--json"]);
    let answer: Value = serde_json::from_slice(&status.stdout).unwrap();
    assert_eq!(answer["model"]["installed"], false);

    for (arguments, reason) in [
        (vec!["transcribe", recording], "The model is not downloaded"),
        (vec!["transcribe", "missing.wav"], "could not be read"),
        (vec!["transcribe"], "Name the recording"),
        (vec!["status", "--language", "en"], "no option --language"),
        (vec!["status", recording], "does not take"),
    ] {
        let refused = command(cache.path(), &arguments);
        assert!(!refused.status.success());
        assert!(String::from_utf8_lossy(&refused.stderr).contains(reason));
        assert!(refused.stdout.is_empty());
        let refused = command(cache.path(), &[&arguments[..], &["--json"]].concat());
        assert!(!refused.status.success());
        let answer: Value = serde_json::from_slice(&refused.stdout).unwrap();
        assert!(answer["error"].as_str().unwrap().contains(reason));
    }
    let refused = command(cache.path(), &["transcribe", recording, "--language"]);
    assert!(!refused.status.success());
    assert!(String::from_utf8_lossy(&refused.stderr).contains("--language requires"));
}

#[test]
fn an_unknown_command_shows_the_help_instead_of_starting_a_server() {
    let cache = tempfile::tempdir().unwrap();
    let refused = command(cache.path(), &["later"]);
    assert_eq!(refused.status.code(), Some(2));
    let error = String::from_utf8(refused.stderr).unwrap();
    assert!(error.contains("Unknown command: later"));
    assert!(error.contains("Usage:"));
}

#[cfg(unix)]
#[tokio::test]
async fn a_server_on_its_own_keeps_a_log_that_a_command_prints() {
    let cache = tempfile::tempdir().unwrap();
    let run = |options: &[&str]| {
        let (mut running, _url) = start(cache.path(), options);
        unsafe { libc::kill(running.0.id() as i32, libc::SIGTERM) };
        assert!(running.0.wait().unwrap().success());
    };
    run(&["--no-log-files"]);
    assert!(command(cache.path(), &["logs"]).stdout.is_empty());
    run(&[]);
    let printed = command(cache.path(), &["logs"]).stdout;
    let lines: Vec<Value> = String::from_utf8(printed)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(lines[0]["operation"], "voice.server.start");
    assert_eq!(lines[1]["operation"], "voice.server.stop");
    assert_eq!(lines[1]["action"], "signal");
}

#[test]
fn exit_without_clients_requires_a_duration() {
    let output = Command::new(env!("CARGO_BIN_EXE_othrys-voice-server"))
        .arg("--exit-without-clients")
        .output()
        .unwrap();
    assert!(!output.status.success());
    assert!(String::from_utf8_lossy(&output.stderr).contains("requires a number of seconds"));
}

#[cfg(unix)]
#[test]
fn a_request_to_stop_right_after_the_start_ends_it_cleanly() {
    let cache = tempfile::tempdir().unwrap();
    let (mut running, _url) = start(cache.path(), &[]);
    unsafe { libc::kill(running.0.id() as i32, libc::SIGTERM) };
    assert!(running.0.wait().unwrap().success());
}

#[tokio::test]
async fn it_stays_while_a_client_listens_and_exits_by_itself_once_none_does() {
    let cache = tempfile::tempdir().unwrap();
    let (mut running, url) = start(cache.path(), &["--exit-without-clients", "3"]);
    let events = reqwest::Client::new()
        .post(format!("{url}/voice/events"))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    tokio::time::sleep(Duration::from_secs(5)).await;
    assert!(running.0.try_wait().unwrap().is_none());
    drop(events);
    let exited = tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            if let Some(status) = running.0.try_wait().unwrap() {
                return status;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .unwrap();
    assert!(exited.success());
}

#[tokio::test]
async fn a_new_install_offers_the_model_and_recording_leases_protect_deletion() {
    let cache = tempfile::tempdir().unwrap();
    let (_running, url) = start(cache.path(), &[]);
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .unwrap();
    let status: Value = serde_json::from_str(
        &client
            .get(format!("{url}/voice/status"))
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(status["phase"], "missing");
    assert_eq!(status["model"]["installed"], false);
    assert_eq!(status["model"]["license"], "Apache-2.0");
    let cross_origin = client
        .post(format!("{url}/voice/warm"))
        .header("origin", "https://untrusted.example")
        .header("content-type", "application/json")
        .body("{}")
        .send()
        .await
        .unwrap();
    assert_eq!(cross_origin.status(), 403);
    let warmed: Value = serde_json::from_str(
        &client
            .post(format!("{url}/voice/warm"))
            .header("content-type", "application/json")
            .body("{}")
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(warmed["phase"], "missing");
    assert_eq!(warmed["status"]["model"]["bytes"], 2_352_361_856_u64);
    let lease = warmed["lease"].as_str().unwrap();
    let refused = client
        .delete(format!("{url}/voice/model"))
        .send()
        .await
        .unwrap();
    assert_eq!(refused.status(), 409);
    let renewed: Value = serde_json::from_str(
        &client
            .post(format!("{url}/voice/warm"))
            .header("content-type", "application/json")
            .body(json!({"lease":lease}).to_string())
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap(),
    )
    .unwrap();
    assert_eq!(renewed["lease"], lease);
    client
        .post(format!("{url}/voice/warm"))
        .header("content-type", "application/json")
        .body(json!({"lease":lease,"release":true}).to_string())
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    client
        .delete(format!("{url}/voice/model"))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    assert!(!cache.path().join("recordings").exists());
}
