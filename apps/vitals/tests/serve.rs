use serde_json::{json, Value};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::TcpStream,
    path::Path,
    process::{Child, Command, Output, Stdio},
};

#[cfg(unix)]
const LONGEST_LIFE_SECONDS: u32 = 120;

struct Vitals {
    home: tempfile::TempDir,
    server: Child,
    address: String,
}

fn command(home: &Path, args: &[&str]) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_othrys-vitals"));
    command.args(args).env("OTHRYS_VITALS_HOME", home);
    end_by_itself(&mut command);
    command
}

/// A test that is killed cannot clean up, so the system ends what it started.
#[cfg(unix)]
fn end_by_itself(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    let set_alarm = || {
        unsafe { libc::alarm(LONGEST_LIFE_SECONDS) };
        Ok(())
    };
    unsafe { command.pre_exec(set_alarm) };
}

#[cfg(windows)]
fn end_by_itself(_command: &mut Command) {}

impl Vitals {
    fn serving() -> Self {
        let home = tempfile::tempdir().unwrap();
        let mut server = command(home.path(), &["serve", "--port", "0"])
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut line = String::new();
        BufReader::new(server.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        let ready: Value = serde_json::from_str(&line).unwrap();
        let address = ready["url"].as_str().unwrap().replace("http://", "");
        Self {
            home,
            server,
            address,
        }
    }

    fn run(&self, args: &[&str]) -> Output {
        command(self.home.path(), args).output().unwrap()
    }

    fn ask(&self, request: &str, headers: &[&str], body: &str) -> (u16, Value) {
        let mut stream = TcpStream::connect(&self.address).unwrap();
        let mut head = vec![
            format!("{request} HTTP/1.1"),
            "Connection: close".to_owned(),
        ];
        if !headers.iter().any(|header| header.starts_with("Host:")) {
            head.push(format!("Host: {}", self.address));
        }
        head.extend(headers.iter().map(|header| (*header).to_owned()));
        head.push(format!("Content-Length: {}", body.len()));
        write!(stream, "{}\r\n\r\n{body}", head.join("\r\n")).unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).unwrap();
        let (head, body) = answer.split_once("\r\n\r\n").unwrap();
        let status = head.split(' ').nth(1).unwrap().parse().unwrap();
        (status, serde_json::from_str(body).unwrap())
    }

    fn get(&self, path: &str) -> Value {
        let (status, answer) = self.ask(&format!("GET {path}"), &[], "");
        assert_eq!(status, 200, "{answer}");
        answer
    }

    fn rename(&self, body: &str) -> (u16, Value) {
        self.ask("PUT /v1/name", &["Content-Type: application/json"], body)
    }

    fn log(&self) -> Vec<Value> {
        String::from_utf8(self.run(&["logs"]).stdout)
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }
}

impl Drop for Vitals {
    fn drop(&mut self) {
        let _ = self.server.kill();
        let _ = self.server.wait();
    }
}

#[test]
fn a_new_name_shows_everywhere_without_a_restart() {
    let vitals = Vitals::serving();
    let own = vitals.get("/v1/now")["computer"].clone();
    assert_eq!(vitals.get("/v1/now")["name"], own);

    let (status, answer) = vitals.rename(r#"{"name":"  Homelab "}"#);
    assert_eq!((status, &answer["name"]), (200, &json!("Homelab")));
    assert_eq!(answer["computer"], own);
    assert_eq!(vitals.run(&["name"]).stdout, b"Homelab\n");

    vitals.run(&["name", "Leo's", "laptop"]);
    for path in ["/v1/now", "/v1/day"] {
        let answer = vitals.get(path);
        assert_eq!(answer["name"], "Leo's laptop");
        assert_eq!(answer["computer"], own);
    }

    assert_eq!(vitals.rename(r#"{"name":null}"#).1["name"], own);
    vitals.run(&["name", "Homelab"]);
    vitals.run(&["name", "--reset"]);
    assert_eq!(vitals.get("/v1/now")["name"], own);

    let log = vitals.log();
    let renames: Vec<&Value> = log
        .iter()
        .filter(|line| line["operation"] == "vitals.rename")
        .map(|line| &line["action"])
        .collect();
    assert_eq!(renames, ["set", "set", "reset", "set", "reset"]);
    assert!(!json!(log).to_string().contains("Homelab"));
}

#[test]
fn a_name_that_cannot_be_shown_is_refused() {
    let vitals = Vitals::serving();
    let long = "x".repeat(61);
    for body in [
        r#"{"name":"two\nlines"}"#.to_owned(),
        r#"{"name":"Homelab\n"}"#.to_owned(),
        json!({ "name": long }).to_string(),
        r#"{"name":7}"#.to_owned(),
        "Homelab".to_owned(),
    ] {
        assert_eq!(vitals.rename(&body).0, 400, "{body}");
    }
    assert!(!vitals.run(&["name", &long]).status.success());
    let longest = &long[1..];
    assert_eq!(
        vitals.rename(&json!({ "name": longest }).to_string()).0,
        200
    );
}

#[test]
fn a_web_page_can_neither_read_nor_rename() {
    let vitals = Vitals::serving();
    let json = "Content-Type: application/json";
    let name = r#"{"name":"taken over"}"#;
    for headers in [
        ["Origin: https://page.example", json],
        ["Sec-Fetch-Site: cross-site", json],
        ["Sec-Fetch-Site: none", json],
        ["Host: page.example", json],
        ["Host: page.example:4748", json],
    ] {
        assert_eq!(vitals.ask("PUT /v1/name", &headers, name).0, 403);
        assert_eq!(vitals.ask("GET /v1/now", &headers, "").0, 403);
    }
    let form = ["Content-Type: text/plain"];
    assert_eq!(vitals.ask("PUT /v1/name", &form, name).0, 415);
    let now = vitals.get("/v1/now");
    assert_eq!(now["name"], now["computer"]);
}

#[test]
fn tailscale_and_this_computer_may_ask() {
    let vitals = Vitals::serving();
    for host in [
        "Host: homelab.tail1234.ts.net",
        "Host: homelab",
        "Host: localhost:4748",
        "Host: [::1]:4748",
    ] {
        assert_eq!(vitals.ask("GET /v1/now", &[host], "").0, 200, "{host}");
    }
}

#[test]
fn any_span_of_the_history_can_be_asked_for() {
    let vitals = Vitals::serving();
    let folder = vitals.home.path().join("history");
    fs::create_dir(&folder).unwrap();
    let minute = |at: &str| {
        let line = json!({
            "at": at,
            "cores": { "total": 8, "inUse": 2.7 },
            "heat": { "celsius": 79.0, "limitCelsius": 94.0, "state": "hot" },
        });
        format!("{line}\n")
    };
    fs::write(
        folder.join("2026-12-01.jsonl"),
        minute("2026-12-01T23:58:00Z") + &minute("2026-12-01T23:59:00Z"),
    )
    .unwrap();
    fs::write(
        folder.join("2026-12-02.jsonl"),
        minute("2026-12-02T00:00:00Z"),
    )
    .unwrap();

    let span = "/v1/history?from=2026-12-01T23%3A59%3A00Z&to=2026-12-02T00:01:00Z";
    let answer = vitals.get(span);
    let minutes = answer["minutes"].as_array().unwrap();
    assert_eq!(minutes.len(), 2);
    assert_eq!(minutes[0]["at"], "2026-12-01T23:59:00Z");
    assert_eq!(minutes[1]["heat"]["state"], "hot");

    let args = [
        "history",
        "--from",
        "2026-12-01T23:59:00Z",
        "--to",
        "2026-12-02T00:01:00Z",
    ];
    let printed = vitals.run(&[&args[..], &["--json"]].concat());
    let printed: Value = serde_json::from_slice(&printed.stdout).unwrap();
    assert_eq!(printed["minutes"], answer["minutes"]);
    let thinned = vitals.get(&format!("{span}&points=1"));
    assert_eq!(thinned["points"].as_array().unwrap().len(), 1);
    assert_eq!(thinned["points"][0]["minutes"], 2);
    assert_eq!(thinned["hot"]["minutes"], 2);
    assert_eq!(thinned["since"], "2026-12-01T23:58:00Z");
    let printed = vitals.run(&[&args[..], &["--points", "1", "--json"]].concat());
    let printed: Value = serde_json::from_slice(&printed.stdout).unwrap();
    assert_eq!(printed, thinned);
    assert!(!vitals
        .run(&[&args[..], &["--points", "1"]].concat())
        .status
        .success());
    for points in ["0", "2001", "many"] {
        let path = format!("GET {span}&points={points}");
        assert_eq!(vitals.ask(&path, &[], "").0, 400);
    }
    let text = String::from_utf8(vitals.run(&args).stdout).unwrap();
    assert!(text.contains("2.7 (most 3)"), "{text}");
    assert!(text.contains("Hot for 2 minutes"), "{text}");
}

#[test]
fn a_failed_request_is_logged_once_without_what_was_typed() {
    let vitals = Vitals::serving();
    for path in ["/v1/secret", "/v1/secret", "/v1/history?from=yesterday"] {
        assert!(vitals.ask(&format!("GET {path}"), &[], "").0 >= 400);
    }
    let failures: Vec<Value> = vitals
        .log()
        .into_iter()
        .filter(|line| line["operation"] == "vitals.request")
        .collect();
    let seen: Vec<Value> = failures
        .iter()
        .map(|line| json!([line["name"], line["code"], line["level"]]))
        .collect();
    assert_eq!(
        seen,
        [
            json!(["unknown", "HTTP_404", "warn"]),
            json!(["/v1/history", "HTTP_400", "warn"]),
        ]
    );
}

#[cfg(unix)]
#[test]
fn starting_and_stopping_are_logged() {
    let mut vitals = Vitals::serving();
    let stop = format!("kill {}", vitals.server.id());
    assert!(Command::new("sh")
        .args(["-c", &stop])
        .status()
        .unwrap()
        .success());
    vitals.server.wait().unwrap();
    let printed = String::from_utf8(vitals.run(&["logs"]).stdout).unwrap();
    assert!(printed.starts_with(r#"{"v":1,"at":"2"#), "{printed}");
    let log = vitals.log();
    assert_eq!(log.len(), 2);
    assert_eq!(log[0]["operation"], "vitals.start");
    assert_eq!(log[0]["name"], env!("CARGO_PKG_VERSION"));
    assert_eq!(log[0]["source"], "othrys-vitals");
    assert_eq!(log[1]["operation"], "vitals.stop");
    assert_eq!(log[1]["action"], "signal");
    assert!(log[1]["ms"].is_number());
}

#[test]
fn a_taken_port_is_said_and_logged() {
    let vitals = Vitals::serving();
    let port = vitals.address.rsplit(':').next().unwrap();
    let second = vitals.run(&["serve", "--port", port]);
    assert!(!second.status.success());
    let error = String::from_utf8(second.stderr).unwrap();
    assert!(error.contains(port), "{error}");
    let log = vitals.log();
    assert_eq!(log[1]["operation"], "vitals.start");
    assert_eq!(log[1]["code"], "IO_ADDRINUSE");
}

#[cfg(unix)]
#[test]
fn a_command_runs_as_if_typed_alone_and_is_kept_with_what_it_used() {
    let vitals = Vitals::serving();
    let port = vitals.address.rsplit(':').next().unwrap();
    let busy = "i=0; while [ $i -lt 300000 ]; do i=$((i+1)); done";
    let script = format!("sh -c '{busy}'; echo out; echo err >&2; exit 3");
    let output = vitals.run(&[
        "run",
        "--port",
        port,
        "--name",
        "A busy loop",
        "--ref",
        "task-1",
        "--",
        "sh",
        "-c",
        &script,
    ]);
    assert_eq!(output.status.code(), Some(3));
    assert_eq!(output.stdout, b"out\n");
    assert_eq!(output.stderr, b"err\n");

    let runs = vitals.get("/v1/runs")["runs"].clone();
    let [run] = &runs.as_array().unwrap()[..] else {
        panic!("{runs}");
    };
    assert_eq!(run["name"], "A busy loop");
    assert_eq!(
        (&run["kind"], &run["ref"]),
        (&json!("command"), &json!("task-1"))
    );
    assert_eq!(
        (&run["state"], &run["exitCode"]),
        (&json!("ended"), &json!(3))
    );
    assert!(run["cores"]["average"].as_f64().unwrap() > 0.0, "{run}");
    assert!(run["memory"]["mostBytes"].as_u64().unwrap() > 0, "{run}");
    let text = String::from_utf8(vitals.run(&["runs"]).stdout).unwrap();
    assert!(text.contains("A busy loop, exit code 3"), "{text}");
}

#[cfg(unix)]
#[test]
fn a_command_runs_also_when_nobody_keeps_it() {
    let home = tempfile::tempdir().unwrap();
    let nobody = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = nobody.local_addr().unwrap().port().to_string();
    drop(nobody);
    let run = |command: &[&str]| {
        let args = [&["run", "--port", &port, "--"], command].concat();
        self::command(home.path(), &args).output().unwrap()
    };
    let output = run(&["sh", "-c", "echo out; exit 4"]);
    assert_eq!(output.status.code(), Some(4));
    assert_eq!(output.stdout, b"out\n");
    let error = String::from_utf8(output.stderr).unwrap();
    assert!(error.contains("is not kept"), "{error}");
    assert_eq!(run(&["no-such-program"]).status.code(), Some(127));
}

#[cfg(windows)]
#[test]
fn a_run_ends_with_the_whole_exit_code() {
    let home = tempfile::tempdir().unwrap();
    let args = ["run", "--port", "1", "--", "cmd", "/C", "exit 256"];
    let output = command(home.path(), &args).output().unwrap();
    assert_eq!(output.status.code(), Some(256));
}

#[cfg(unix)]
#[test]
fn stopping_the_run_stops_its_command() {
    let vitals = Vitals::serving();
    let port = vitals.address.rsplit(':').next().unwrap();
    let args = [
        "run",
        "--port",
        port,
        "--",
        "sh",
        "-c",
        "echo ready; exec sleep 20",
    ];
    let mut run = command(vitals.home.path(), &args)
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut ready = String::new();
    let mut output = BufReader::new(run.stdout.take().unwrap());
    output.read_line(&mut ready).unwrap();
    let stop = format!("kill {}", run.id());
    assert!(Command::new("sh")
        .args(["-c", &stop])
        .status()
        .unwrap()
        .success());
    assert_eq!(run.wait().unwrap().code(), Some(128 + 15));
    assert_eq!(output.read_line(&mut ready).unwrap(), 0);
    assert_eq!(vitals.get("/v1/runs")["runs"][0]["exitCode"], 143);
}

#[cfg(unix)]
struct Stopped(Child);

#[cfg(unix)]
impl Drop for Stopped {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[cfg(unix)]
#[test]
fn a_run_shows_its_use_while_it_goes_on_and_after_a_restart() {
    let mut vitals = Vitals::serving();
    let mut busy = Command::new("sh");
    busy.args(["-c", "while :; do sleep 0.05; done"]);
    end_by_itself(&mut busy);
    let busy = Stopped(busy.spawn().unwrap());
    let start = json!({ "id": "1", "name": "Busy", "pid": busy.0.id() }).to_string();
    let json = "Content-Type: application/json";
    assert_eq!(vitals.ask("POST /v1/runs", &[json], &start).0, 200);
    let is_measured = (0..100).any(|_| {
        std::thread::sleep(std::time::Duration::from_millis(200));
        vitals.get("/v1/runs")["runs"][0]["cores"].is_object()
    });
    assert!(is_measured);

    let stop = format!("kill {}", vitals.server.id());
    let stopped = Command::new("sh").args(["-c", &stop]).status();
    assert!(stopped.unwrap().success());
    vitals.server.wait().unwrap();
    let kept = vitals.run(&["runs", "--json"]).stdout;
    let kept: Value = serde_json::from_slice(&kept).unwrap();
    assert_eq!(kept["runs"][0]["state"], "running");
    assert!(kept["runs"][0]["cores"].is_object(), "{kept}");
}

#[test]
fn only_programs_on_this_computer_say_what_runs_here() {
    let vitals = Vitals::serving();
    let json = "Content-Type: application/json";
    let body = r#"{"id":"1","name":"Taken over"}"#;
    for headers in [
        [json, "Host: homelab.tail1234.ts.net"],
        [json, "X-Forwarded-For: 100.64.0.9"],
        [json, "Origin: https://page.example"],
    ] {
        assert_eq!(vitals.ask("POST /v1/runs", &headers, body).0, 403);
        let job = r#"{"id":"1","name":"Taken over","pid":1}"#;
        assert_eq!(vitals.ask("POST /v1/line", &headers, job).0, 403);
    }
    assert_eq!(vitals.get("/v1/line")["waiting"], json!([]));
    assert_eq!(vitals.get("/v1/line")["running"], json!([]));
    let answer = vitals.get("/v1/runs");
    assert_eq!(answer["runs"], json!([]));
    let (status, _) = vitals.ask("GET /v1/runs", &["Host: homelab.tail1234.ts.net"], "");
    assert_eq!(status, 200);
    assert_eq!(vitals.ask("POST /v1/runs", &[json], body).0, 200);
}

#[test]
fn another_computer_may_change_the_line_but_add_nothing_to_it() {
    let vitals = Vitals::serving();
    let json = "Content-Type: application/json";
    let pid = std::process::id();
    for id in ["1", "2", "3"] {
        let job = json!({ "id": id, "name": "Build", "pid": pid, "memoryBytes": 1_u64 << 60 });
        let (status, _) = vitals.ask("POST /v1/line", &[json], &job.to_string());
        assert_eq!(status, 200);
    }
    let change = r#"{"id":"3","action":"moveBefore","before":"2"}"#;
    let page = [json, "Origin: https://page.example"];
    assert_eq!(vitals.ask("PUT /v1/line", &page, change).0, 403);
    let tailnet = [json, "Host: homelab.tail1234.ts.net"];
    let (status, line) = vitals.ask("PUT /v1/line", &tailnet, change);
    assert_eq!((status, &line["waiting"][0]["id"]), (200, &json!("3")));
    let gone = r#"{"id":"9","action":"toFront"}"#;
    assert_eq!(vitals.ask("PUT /v1/line", &[json], gone).0, 404);
    let wrong = r#"{"id":"3","action":"run"}"#;
    assert_eq!(vitals.ask("PUT /v1/line", &[json], wrong).0, 400);
    let log = vitals.log();
    let moved = log.iter().find(|line| line["action"] == "move_before");
    let moved = moved.unwrap();
    assert_eq!(
        (&moved["name"], &moved["correlationId"]),
        (&json!("another_computer"), &json!("3"))
    );
}

#[test]
fn a_list_of_runs_can_be_asked_for_in_pages() {
    let vitals = Vitals::serving();
    let json = "Content-Type: application/json";
    for id in ["first", "second & last"] {
        let body = json!({ "id": id, "name": id }).to_string();
        assert_eq!(vitals.ask("POST /v1/runs", &[json], &body).0, 200);
    }
    assert_eq!(vitals.get("/v1/runs")["older"], Value::Null);
    let newest = vitals.get("/v1/runs?limit=1");
    assert_eq!(newest["runs"].as_array().unwrap().len(), 1);
    assert_eq!(newest["runs"][0]["id"], "second & last");

    let older = newest["older"].as_str().unwrap();
    let encoded: String = form_urlencoded::byte_serialize(older.as_bytes()).collect();
    let next = vitals.get(&format!("/v1/runs?limit=1&before={encoded}"));
    assert_eq!(next["runs"][0]["id"], "first");
    assert_eq!(next["older"], Value::Null);
    let args = ["runs", "--limit", "1", "--before", older, "--json"];
    let printed: Value = serde_json::from_slice(&vitals.run(&args).stdout).unwrap();
    assert_eq!(printed["runs"], next["runs"]);

    for wrong in ["limit=0", "limit=1001", "before=yesterday"] {
        let path = format!("GET /v1/runs?{wrong}");
        assert_eq!(vitals.ask(&path, &[], "").0, 400, "{wrong}");
    }
}

fn same_shape(recorded: &Value, given: &Value, place: &str) {
    match (recorded, given) {
        (Value::Null, _) | (_, Value::Null) => {}
        (Value::Object(recorded), Value::Object(given)) => {
            let names = |fields: &serde_json::Map<String, Value>| {
                let mut names: Vec<String> = fields.keys().cloned().collect();
                names.sort();
                names
            };
            assert_eq!(names(recorded), names(given), "{place}");
            for (name, value) in recorded {
                same_shape(value, &given[name], &format!("{place}.{name}"));
            }
        }
        (Value::Array(recorded), Value::Array(given)) => {
            if let (Some(recorded), Some(given)) = (recorded.first(), given.first()) {
                same_shape(recorded, given, &format!("{place}[]"));
            }
        }
        _ => assert_eq!(
            std::mem::discriminant(recorded),
            std::mem::discriminant(given),
            "{place}"
        ),
    }
}

#[test]
fn answers_keep_the_fields_that_others_test_against() {
    let vitals = Vitals::serving();
    let folder = vitals.home.path().join("history");
    fs::create_dir(&folder).unwrap();
    let minute = include_str!("recorded/answers/minute.jsonl");
    fs::write(folder.join("2026-12-24.jsonl"), minute).unwrap();
    let span = "/v1/history?from=2026-12-24T00:00:00Z&to=2026-12-25T00:00:00Z";
    for (path, recorded) in [
        ("/", include_str!("recorded/answers/root.json")),
        ("/v1/now", include_str!("recorded/answers/now.json")),
        (
            "/v1/now",
            include_str!("recorded/answers/now-disk-nearly-full.json"),
        ),
        (span, include_str!("recorded/answers/minutes.json")),
        (
            &format!("{span}&points=100"),
            include_str!("recorded/answers/points.json"),
        ),
    ] {
        let recorded = serde_json::from_str(recorded).unwrap();
        same_shape(&recorded, &vitals.get(path), path);
    }
}
