#![cfg(target_os = "linux")]

use serde_json::Value;
use std::{
    fs,
    net::{TcpListener, TcpStream},
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const OWN: &str = "100.100.1.1";
const OWN_LATER: &str = "100.100.1.9";
const FROM_THE_PROVIDER: &str = "100.101.0.1";
const OTHER: &str = "100.100.1.2";
const STRANGER: &str = "10.77.0.2";
const SCRIPT_AS_ADMIN: [&str; 3] = ["-n", "sh", "-ec"];

/// A second computer in a network of its own, at the other end of an interface named like Tailscale's.
struct Network;

fn as_admin(script: &str) -> bool {
    let mut admin = Command::new("sudo");
    let status = admin.args(SCRIPT_AS_ADMIN).arg(script).status();
    status.unwrap().success()
}

impl Network {
    fn without_tailscale() -> Self {
        assert!(as_admin(&format!(
            "ip netns add other
             ip link add provider type dummy
             ip addr add {FROM_THE_PROVIDER}/24 dev provider
             ip link set provider up"
        )));
        Self
    }

    fn start_tailscale(&self) {
        assert!(as_admin(&format!(
            "ip link add tailscale0 type veth peer name away netns other
             ip addr add {OWN}/24 dev tailscale0
             ip addr add 10.77.0.1/24 dev tailscale0
             ip link set tailscale0 up
             ip -n other addr add {OTHER}/24 dev away
             ip -n other addr add {STRANGER}/24 dev away
             ip -n other link set away up"
        )));
    }

    /// The status of an answer that the other computer gets, or nothing.
    fn asks(&self, from: &str, to: &str, call: &[&str]) -> Option<u16> {
        let url = format!("http://{to}:4748{}", call[0]);
        let output = Command::new("sudo")
            .args(["-n", "ip", "netns", "exec", "other", "curl", "-s"])
            .args(["-m", "5", "-o", "/dev/null", "-w", "%{http_code}"])
            .args(["--interface", from])
            .args(["-H", "Content-Type: application/json"])
            .args(&call[1..])
            .arg(url)
            .output()
            .unwrap();
        let status = String::from_utf8(output.stdout).unwrap().parse().unwrap();
        (status > 0).then_some(status)
    }
}

impl Drop for Network {
    fn drop(&mut self) {
        as_admin(
            "ip link del tailscale0 || true; ip link del provider || true; ip netns del other",
        );
    }
}

struct Vitals {
    home: tempfile::TempDir,
    server: Child,
}

impl Vitals {
    fn serving() -> Self {
        let home = tempfile::tempdir().unwrap();
        let server = Self::command(&home, &["serve"])
            .stdout(Stdio::null())
            .spawn();
        let vitals = Self {
            server: server.unwrap(),
            home,
        };
        until("it answers here", || is_reachable("127.0.0.1"));
        vitals
    }

    fn command(home: &tempfile::TempDir, args: &[&str]) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_othrys-vitals"));
        command.args(args).env("OTHRYS_VITALS_HOME", home.path());
        command
    }

    fn says(&self, args: &[&str]) -> String {
        let output = Self::command(&self.home, args).output().unwrap();
        assert!(output.status.success());
        String::from_utf8(output.stdout).unwrap()
    }

    fn failures(&self) -> usize {
        let log = self.says(&["logs"]);
        let lines = log
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap());
        let is_failure =
            |line: &Value| line["operation"] == "vitals.share" && line["level"] == "error";
        lines.filter(is_failure).count()
    }
}

impl Drop for Vitals {
    fn drop(&mut self) {
        let _ = self.server.kill();
        let _ = self.server.wait();
    }
}

fn is_reachable(address: &str) -> bool {
    TcpStream::connect((address, 4748)).is_ok()
}

fn until(what: &str, is_so: impl Fn() -> bool) {
    let started = Instant::now();
    while !is_so() {
        assert!(
            started.elapsed() < Duration::from_secs(30),
            "not so: {what}"
        );
        thread::sleep(Duration::from_millis(100));
    }
}

#[test]
#[ignore = "changes the network"]
fn another_computer_can_ask_only_over_tailscale_and_only_what_it_may() {
    let network = Network::without_tailscale();
    let vitals = Vitals::serving();
    assert!(vitals.says(&["share"]).contains("not up here yet"));
    network.start_tailscale();
    until("it waited for Tailscale", || is_reachable(OWN));
    assert!(vitals
        .says(&["share"])
        .contains("http://100.100.1.1:4748\n"));
    assert!(!is_reachable(FROM_THE_PROVIDER) && !is_reachable("10.77.0.1"));

    let run = r#"{"id":"1","name":"Taken over"}"#;
    let job = r#"{"id":"1","name":"Taken over","pid":1}"#;
    let own_name = ["-H", "Host: localhost:4748"];
    assert_eq!(network.asks(OTHER, OWN, &["/v1/now"]), Some(200));
    for (path, body) in [("/v1/runs", run), ("/v1/line", job)] {
        let call = [path, own_name[0], own_name[1], "-X", "POST", "-d", body];
        assert_eq!(network.asks(OTHER, OWN, &call), Some(403), "{path}");
    }
    let rename = ["/v1/name", "-X", "PUT", "-d", r#"{"name":"Homelab"}"#];
    assert_eq!(network.asks(OTHER, OWN, &rename), Some(200));
    assert_eq!(network.asks(STRANGER, OWN, &["/v1/now"]), Some(403));

    let change =
        format!("ip addr del {OWN}/24 dev tailscale0; ip addr add {OWN_LATER}/24 dev tailscale0");
    assert!(as_admin(&change));
    until("it follows the address", || is_reachable(OWN_LATER));
    assert_eq!(network.asks(OTHER, OWN_LATER, &["/v1/now"]), Some(200));

    assert!(vitals.says(&["share", "--off"]).contains("no longer"));
    until("nobody listens there", || !is_reachable(OWN_LATER));
    assert!(is_reachable("127.0.0.1"));
    let taken = TcpListener::bind((OWN_LATER, 4748)).unwrap();
    let before = vitals.failures();
    assert!(vitals.says(&["share"]).contains("Something else uses port"));
    assert_eq!(vitals.failures(), before + 1);
    drop(taken);
    until("the port is free", || {
        network.asks(OTHER, OWN_LATER, &["/v1/now"]) == Some(200)
    });
    assert!(fs::exists(vitals.home.path().join("shared")).unwrap());
}
