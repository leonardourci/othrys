use othrys_vitals::client;
use serde_json::{json, Value};
use std::{
    env, fs,
    fs::OpenOptions,
    io::{self, BufRead, BufReader, Read, Write},
    path::PathBuf,
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const LONGEST_JOB: Duration = Duration::from_secs(1200);
const LONGEST_WAIT: Duration = Duration::from_secs(1000);
const MORE_THAN_THERE_IS: &str = "1000T";
const GIGABYTE: f64 = 1024.0 * 1024.0 * 1024.0;

/// Not a test of its own: `when` runs this program again with only this one, as a job that works on every system.
#[test]
fn job() {
    let Ok(name) = env::var("JOB") else {
        return;
    };
    thread::spawn(|| {
        thread::sleep(LONGEST_JOB);
        std::process::exit(9);
    });
    let folder = PathBuf::from(env::var("JOB_FOLDER").unwrap());
    let number = |name: &str| {
        env::var(name)
            .ok()
            .and_then(|text| text.parse::<f64>().ok())
    };
    let note = |what: &str| {
        let notes = OpenOptions::new()
            .create(true)
            .append(true)
            .open(folder.join("notes"));
        notes
            .unwrap()
            .write_all(format!("{what} {name}\n").as_bytes())
            .unwrap();
    };
    let memory = vec![1_u8; number("JOB_BYTES").unwrap_or_default() as usize];
    for _ in 0..number("JOB_CORES").unwrap_or_default() as usize {
        thread::spawn(|| loop {
            std::hint::spin_loop();
        });
    }
    note("start");
    if env::var("JOB_READS").is_ok() {
        note(&io::read_to_string(io::stdin()).unwrap());
    }
    let is_let_go = || ["all", &name].iter().any(|name| folder.join(name).exists());
    while !is_let_go() {
        thread::sleep(Duration::from_millis(50));
    }
    let mut a_byte_of_each_page = std::hint::black_box(&memory).iter().step_by(4096);
    assert!(a_byte_of_each_page.all(|byte| *byte == 1));
    note("end");
    std::process::exit(number("JOB_EXIT").unwrap_or_default() as i32);
}

struct Ended(Child);

impl Drop for Ended {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

struct Computer {
    folder: tempfile::TempDir,
    server: Option<Ended>,
    port: u16,
}

impl Computer {
    fn watched() -> Self {
        let mut computer = Self {
            folder: tempfile::tempdir().unwrap(),
            server: None,
            port: 0,
        };
        computer.serve();
        computer
    }

    fn vitals(&self, args: &[&str]) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_othrys-vitals"));
        command
            .args(args)
            .env("OTHRYS_VITALS_HOME", self.folder.path().join("home"));
        command
    }

    fn serve(&mut self) {
        let port = self.port.to_string();
        let mut server = self
            .vitals(&["serve", "--port", &port])
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut line = String::new();
        let mut output = BufReader::new(server.stdout.take().unwrap());
        self.server = Some(Ended(server));
        output.read_line(&mut line).unwrap();
        let ready: Value = serde_json::from_str(&line).unwrap();
        let url = ready["url"].as_str().unwrap();
        self.port = url.rsplit(':').next().unwrap().parse().unwrap();
    }

    fn kill_vitals(&mut self) {
        self.server = None;
    }

    fn job(&self, name: &str, options: &[&str]) -> Command {
        let port = self.port.to_string();
        let mut command = self.vitals(&["when", "--port", &port, "--name", name]);
        command
            .args(options)
            .arg("--")
            .arg(env::current_exe().unwrap())
            .args(["--exact", "job", "--nocapture"])
            .env("JOB", name)
            .env("JOB_FOLDER", self.folder.path())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        command
    }

    fn start(&self, name: &str, options: &[&str]) -> Ended {
        self.begin(name, self.job(name, options))
    }

    fn begin(&self, name: &str, mut job: Command) -> Ended {
        let job = Ended(job.spawn().unwrap());
        until("the job is in the line", || {
            let line = self.line();
            [&line["running"], &line["waiting"]]
                .iter()
                .any(|jobs| names(jobs).contains(&name.to_owned()))
        });
        job
    }

    fn ask(&self, path: &str) -> Value {
        let (status, answer) = client::ask(self.port, "GET", path, "").unwrap();
        assert_eq!(status, 200, "{answer}");
        serde_json::from_str(&answer).unwrap()
    }

    fn line(&self) -> Value {
        self.ask("/v1/line")
    }

    fn let_go(&self, name: &str) {
        fs::write(self.folder.path().join(name), "").unwrap();
    }

    fn notes(&self) -> Vec<String> {
        let notes = fs::read_to_string(self.folder.path().join("notes")).unwrap_or_default();
        notes.lines().map(str::to_owned).collect()
    }

    fn until_noted(&self, what: &str) {
        until(what, || self.notes().iter().any(|note| note == what));
    }

    fn log(&self) -> Vec<Value> {
        let printed = self.vitals(&["logs"]).output().unwrap().stdout;
        let printed = String::from_utf8(printed).unwrap();
        let lines = printed.lines().map(serde_json::from_str);
        lines.map(Result::unwrap).collect()
    }
}

fn names(jobs: &Value) -> Vec<String> {
    let jobs = jobs.as_array().unwrap().iter();
    jobs.map(|job| job["name"].as_str().unwrap().to_owned())
        .collect()
}

fn running_or_waiting_first(line: &Value) -> &Value {
    let first = [&line["running"][0], &line["waiting"][0]];
    first.into_iter().find(|job| job.is_object()).unwrap()
}

fn until(what: &str, mut is_so: impl FnMut() -> bool) {
    let started = Instant::now();
    while !is_so() {
        assert!(started.elapsed() < LONGEST_WAIT, "not so in time: {what}");
        thread::sleep(Duration::from_millis(100));
    }
}

fn ended(job: &mut Ended) -> Option<i32> {
    let mut status = None;
    until("the job has ended", || {
        status = job.0.try_wait().unwrap();
        status.is_some()
    });
    status.unwrap().code()
}

fn finish(mut job: Ended) -> (Option<i32>, String) {
    let code = ended(&mut job);
    let mut said = String::new();
    let mut errors = job.0.stderr.take().unwrap();
    errors.read_to_string(&mut said).unwrap();
    (code, said)
}

const ALONE: [&str; 2] = ["--memory", MORE_THAN_THERE_IS];

#[test]
fn a_job_ends_with_its_own_code_and_is_kept_as_a_run() {
    let computer = Computer::watched();
    computer.let_go("all");
    let mut job = computer.job(
        "tests",
        &["--cpu", "0", "--memory", "1M", "--ref", "task-1"],
    );
    let (code, said) = finish(Ended(job.env("JOB_EXIT", "3").spawn().unwrap()));
    assert_eq!((code, said.as_str()), (Some(3), ""));
    let runs = computer.ask("/v1/runs");
    let run = &runs["runs"][0];
    assert_eq!(
        (&run["name"], &run["ref"], &run["exitCode"]),
        (&"tests".into(), &"task-1".into(), &3.into())
    );
    let line = computer.line();
    assert_eq!(
        names(&line["running"]).len() + names(&line["waiting"]).len(),
        0
    );
}

#[test]
fn the_second_time_a_job_asks_for_what_it_used_the_first_time() {
    let computer = Computer::watched();
    computer.let_go("tests");
    let mut first = computer.job("tests", &[]);
    first.env("JOB_BYTES", (50 * 1024 * 1024).to_string());
    assert_eq!(finish(Ended(first.spawn().unwrap())).0, Some(0));
    fs::remove_file(computer.folder.path().join("tests")).unwrap();
    let second = computer.start("tests", &[]);
    let line = computer.line();
    let job = running_or_waiting_first(&line);
    assert_eq!(job["alone"], Value::Null);
    let used = &computer.ask("/v1/runs")["runs"];
    let first = used.as_array().unwrap().last().unwrap();
    assert_eq!(job["memoryBytes"], first["memory"]["mostBytes"]);
    computer.let_go("all");
    drop(second);
}

#[test]
fn the_next_job_waits_says_why_and_shows_in_the_line() {
    let computer = Computer::watched();
    let first = computer.start("first", &ALONE);
    let second = computer.start("second", &ALONE);
    computer.until_noted("start first");
    let port = computer.port.to_string();
    let shown = computer
        .vitals(&["line", "--port", &port])
        .output()
        .unwrap();
    let shown = String::from_utf8(shown.stdout).unwrap();
    assert!(
        shown.contains("runs ") && shown.contains("first"),
        "{shown}"
    );
    assert!(
        shown.contains("second, waits for the others to end"),
        "{shown}"
    );
    computer.let_go("all");
    assert_eq!(finish(first).0, Some(0));
    let (code, said) = finish(second);
    assert_eq!(code, Some(0));
    assert!(said.contains("nothing runs beside it"), "{said}");
    assert!(said.contains("In line at place 1"), "{said}");
    let notes = ["start first", "end first", "start second", "end second"];
    assert_eq!(computer.notes(), notes);
}

#[test]
fn a_caller_that_is_killed_gives_its_place_back() {
    let computer = Computer::watched();
    let running = computer.start("running", &ALONE);
    computer.until_noted("start running");
    let waiting = computer.start("waiting", &ALONE);
    let last = computer.start("last", &ALONE);
    drop(waiting);
    until("the place of the killed one is free", || {
        names(&computer.line()["waiting"]) == ["last"]
    });
    drop(running);
    computer.until_noted("start last");
    computer.let_go("all");
    assert_eq!(finish(last).0, Some(0));
    assert!(!computer.notes().contains(&"start waiting".to_owned()));
}

fn all_run_once_and_in_order_after(while_vitals_is_dead: impl FnOnce(&Computer)) {
    let mut computer = Computer::watched();
    let names = ["first", "second", "third", "fourth"];
    let jobs = names.map(|name| computer.start(name, &ALONE));
    computer.until_noted("start first");
    thread::sleep(Duration::from_secs(6));
    computer.kill_vitals();
    while_vitals_is_dead(&computer);
    computer.serve();
    computer.let_go("all");
    for job in jobs {
        assert_eq!(finish(job).0, Some(0));
    }
    let expected = names.map(|name| [format!("start {name}"), format!("end {name}")]);
    assert_eq!(computer.notes(), expected.concat());
}

#[test]
fn when_vitals_is_killed_the_running_job_goes_on_and_the_others_keep_their_order() {
    all_run_once_and_in_order_after(|_| {});
}

#[test]
fn a_damaged_line_loses_nobody_and_keeps_the_order() {
    all_run_once_and_in_order_after(|computer| {
        computer.let_go("first");
        computer.until_noted("end first");
        let file = computer.folder.path().join("home").join("line.json");
        fs::write(file, r#"[{"job":{"id"#).unwrap();
    });
}

#[test]
fn while_vitals_is_away_for_long_the_first_starts_alone_and_the_rest_come_back() {
    all_run_once_and_in_order_after(|computer| {
        computer.let_go("first");
        computer.until_noted("start second");
        thread::sleep(Duration::from_secs(7));
        assert_eq!(computer.notes().last().unwrap(), "start second");
        computer.let_go("second");
        computer.until_noted("end second");
    });
}

#[test]
fn without_vitals_a_job_starts_by_itself_with_one_line_about_it() {
    let mut computer = Computer::watched();
    computer.kill_vitals();
    computer.let_go("all");
    let started = Instant::now();
    let (code, said) = finish(Ended(computer.job("now", &["--now"]).spawn().unwrap()));
    assert_eq!(code, Some(0));
    assert!(started.elapsed() < Duration::from_secs(10));
    assert_eq!(said.lines().count(), 1, "{said}");
    let (code, said) = finish(Ended(computer.job("later", &[]).spawn().unwrap()));
    assert_eq!(code, Some(0));
    assert_eq!(said.lines().count(), 1, "{said}");
    assert!(said.contains("does not answer"), "{said}");
}

#[test]
fn a_job_gets_input_only_when_asked_to() {
    let computer = Computer::watched();
    computer.let_go("all");
    for (name, options, read) in [
        ("a", &["--now"][..], ""),
        ("b", &["--now", "--stdin"], "yes"),
    ] {
        let mut job = computer.job(name, options);
        job.env("JOB_READS", "1").stdin(Stdio::piped());
        let mut job = Ended(job.spawn().unwrap());
        let mut input = job.0.stdin.take().unwrap();
        input.write_all(read.as_bytes()).unwrap();
        let left_open = read.is_empty().then_some(input);
        assert_eq!(finish(job).0, Some(0));
        drop(left_open);
        assert!(computer.notes().contains(&format!("{read} {name}")));
    }
}

#[test]
fn a_job_runs_also_when_nobody_reads_what_is_said_about_it() {
    let mut computer = Computer::watched();
    computer.kill_vitals();
    computer.let_go("all");
    for command in ["when", "run"] {
        let mut job = computer.job(command, &["--now"]);
        if command == "run" {
            job = computer.vitals(&["run", "--port", &computer.port.to_string(), "--"]);
            job.arg(env::current_exe().unwrap())
                .args(["--exact", "job"])
                .env("JOB", command)
                .env("JOB_FOLDER", computer.folder.path())
                .stdout(Stdio::null())
                .stderr(Stdio::piped());
        }
        let mut job = Ended(job.spawn().unwrap());
        drop(job.0.stderr.take());
        assert_eq!(ended(&mut job), Some(0));
        assert!(computer.notes().contains(&format!("end {command}")));
    }
}

#[test]
fn a_long_line_can_be_shown() {
    let computer = Computer::watched();
    for number in 0..150 {
        let job = json!({
            "id": format!("job-{number}"),
            "name": "x".repeat(200),
            "pid": std::process::id(),
        });
        let answer = client::ask(computer.port, "POST", "/v1/line", &job.to_string());
        assert_eq!(answer.unwrap().0, 200);
    }
    let port = computer.port.to_string();
    let shown = computer
        .vitals(&["line", "--port", &port])
        .output()
        .unwrap();
    assert!(shown.status.success());
    let shown = String::from_utf8(shown.stdout).unwrap();
    assert!(shown.contains("(job-149)"), "{shown}");
}

#[test]
fn an_option_that_makes_no_sense_is_refused() {
    let computer = Computer::watched();
    for wrong in [
        ["--memory", "6"],
        ["--memory", "-6G"],
        ["--disk", "manyG"],
        ["--cpu", "NaN"],
        ["--kind", ""],
    ] {
        let (code, said) = finish(Ended(computer.job("a", &wrong).spawn().unwrap()));
        assert_eq!(code, Some(127), "{said}");
        assert!(!said.contains("does not answer"), "{said}");
    }
    assert_eq!(computer.notes(), [""; 0]);
}

fn gigabytes_free(computer: &Computer) -> f64 {
    let memory = &computer.ask("/v1/now")["memory"];
    let bytes = |name: &str| memory[name].as_f64().unwrap();
    (bytes("totalBytes") - bytes("usedBytes")) / GIGABYTE
}

fn filling(computer: &Computer, name: &str, gigabytes: f64) -> Ended {
    let size = format!("{gigabytes}G");
    let mut job = computer.job(name, &["--cpu", "0.5", "--memory", &size]);
    job.env("JOB_BYTES", (gigabytes * 0.9 * GIGABYTE).to_string());
    computer.begin(name, job)
}

#[test]
#[ignore = "fills the memory"]
fn two_real_jobs_that_fit_run_together() {
    let computer = Computer::watched();
    let part = gigabytes_free(&computer) * 0.25;
    let jobs = ["first", "second"].map(|name| filling(&computer, name, part));
    computer.until_noted("start first");
    computer.until_noted("start second");
    assert_eq!(computer.notes().len(), 2);
    computer.let_go("all");
    for job in jobs {
        assert_eq!(finish(job).0, Some(0));
    }
}

#[test]
#[ignore = "fills the memory"]
fn two_real_jobs_that_do_not_fit_run_one_after_the_other() {
    let computer = Computer::watched();
    let part = gigabytes_free(&computer) * 0.6;
    let first = filling(&computer, "first", part);
    computer.until_noted("start first");
    let second = filling(&computer, "second", part);
    thread::sleep(Duration::from_secs(20));
    assert_eq!(computer.notes(), ["start first"]);
    assert_eq!(computer.line()["waiting"][0]["waitsFor"], "memory");
    computer.let_go("all");
    for job in [first, second] {
        assert_eq!(finish(job).0, Some(0));
    }
    let notes = ["start first", "end first", "start second", "end second"];
    assert_eq!(computer.notes(), notes);
}

#[test]
#[ignore = "starts a hundred processes"]
fn fifty_that_wait_at_once_all_run_once_in_the_order_they_came() {
    let computer = Computer::watched();
    let cores = computer.ask("/v1/now")["cores"]["total"].as_f64().unwrap();
    let share = (cores / 4.0).to_string();
    let first = computer.start("first", &ALONE);
    computer.until_noted("start first");
    let names: Vec<String> = (10..60).map(|number| number.to_string()).collect();
    let jobs: Vec<Ended> = names
        .iter()
        .map(|name| computer.start(name, &["--cpu", &share, "--memory", "1M"]))
        .collect();
    let waiting = computer.line()["waiting"].as_array().unwrap().clone();
    assert_eq!(waiting.len(), 50);
    computer.let_go("all");
    finish(first);
    for job in jobs {
        assert_eq!(finish(job).0, Some(0));
    }
    let notes = computer.notes();
    for name in &names {
        let start = format!("start {name}");
        let count = notes.iter().filter(|note| **note == start).count();
        assert_eq!(count, 1, "{start}");
    }
    let came: Vec<&Value> = waiting.iter().map(|job| &job["id"]).collect();
    let log = computer.log();
    let started: Vec<&Value> = log
        .iter()
        .filter(|line| line["operation"] == "vitals.line" && line["action"] == "start")
        .map(|line| &line["correlationId"])
        .skip(1)
        .collect();
    assert_eq!(started, came);
}

#[test]
#[ignore = "keeps every core busy for ten minutes"]
fn busy() {
    let computer = Computer::watched();
    let cores = computer.ask("/v1/now")["cores"]["total"].as_f64().unwrap();
    let hog = Command::new(env::current_exe().unwrap())
        .args(["--exact", "job", "--nocapture"])
        .env("JOB", "hog")
        .env("JOB_CORES", cores.to_string())
        .env("JOB_FOLDER", computer.folder.path())
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    let hog = Ended(hog);
    thread::sleep(Duration::from_secs(20));
    let started = Instant::now();
    let half = (cores / 2.0).to_string();
    let job = computer.start("patient", &["--cpu", &half, "--memory", "1M"]);
    thread::sleep(Duration::from_secs(6));
    eprintln!("{}", computer.line());
    assert_eq!(computer.line()["waiting"][0]["waitsFor"], "cores");
    while started.elapsed() < Duration::from_secs(900) {
        if computer.notes().contains(&"start patient".to_owned()) {
            break;
        }
        thread::sleep(Duration::from_secs(60));
        let asked = Instant::now();
        let line = computer.line();
        let took = asked.elapsed();
        eprintln!("{:?}: {took:?} {}", started.elapsed(), line["waiting"]);
        let saved = fs::read_to_string(computer.folder.path().join("home").join("line.json"));
        eprintln!("saved: {saved:?}");
        for line in computer.log() {
            eprintln!("{line}");
        }
    }
    eprintln!("started after {:?}", started.elapsed());
    for line in computer.log() {
        eprintln!("{line}");
    }
    assert!((580..700).contains(&started.elapsed().as_secs()));
    computer.let_go("all");
    assert_eq!(finish(job).0, Some(0));
    drop(hog);
}

#[test]
#[ignore = "fills the memory"]
fn memory() {
    let computer = Computer::watched();
    let show = |when: &str| {
        let memory = computer.ask("/v1/now")["memory"].clone();
        let runs = computer.ask("/v1/runs")["runs"].clone();
        eprintln!("{when} now {memory} runs {runs}");
        let script = "vm_stat | head -20 | tr '\\n' ' '; ps -axo rss=,command= | sort -rn | grep -- '--exact job' | grep -v grep | head -4 | cut -c1-60; sysctl vm.swapusage";
        let said = Command::new("sh").args(["-c", script]).output().unwrap();
        eprintln!("{}", String::from_utf8_lossy(&said.stdout));
    };
    show("before");
    let part = gigabytes_free(&computer) * 0.6;
    eprintln!("part {part}");
    let _first = filling(&computer, "first", part);
    computer.until_noted("start first");
    for _ in 0..4 {
        thread::sleep(Duration::from_secs(5));
        show("first");
    }
    let _second = filling(&computer, "second", part);
    for _ in 0..4 {
        show("second");
        eprintln!("{}", computer.line());
        thread::sleep(Duration::from_secs(5));
    }
    computer.let_go("all");
}
