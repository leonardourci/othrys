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

#[tokio::test]
async fn a_new_install_offers_the_model_and_recording_leases_protect_deletion() {
    let cache = tempfile::tempdir().unwrap();
    let mut process = Command::new(env!("CARGO_BIN_EXE_othrys-voice-server"))
        .args(["--port", "0"])
        .env("HF_HUB_CACHE", cache.path())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let output = process.stdout.take().unwrap();
    let _running = Running(process);
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut line = String::new();
        BufReader::new(output).read_line(&mut line).unwrap();
        sender.send(line).unwrap();
    });
    let ready: Value =
        serde_json::from_str(&receiver.recv_timeout(Duration::from_secs(20)).unwrap()).unwrap();
    let url = ready["url"].as_str().unwrap();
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
