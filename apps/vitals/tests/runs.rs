use chrono::{DateTime, TimeDelta, Utc};
use othrys_vitals::{
    home::Home,
    processes::{Process, Processes},
    runs::{last_named, Cores, Memory, Page, Refusal, Run, Runs, State, Told},
    table,
};
use std::time::Duration;

const SHELL: u32 = 100;
const MEGABYTE: u64 = 1024 * 1024;

fn time(text: &str) -> DateTime<Utc> {
    format!("2026-12-24T{text}Z").parse().unwrap()
}

fn process(id: u32, parent: u32, cpu_seconds: u64, megabytes: u64) -> Process {
    Process {
        id,
        parent,
        started: 1,
        name: "sh".to_owned(),
        own: Duration::from_secs(cpu_seconds),
        ended_children: Duration::ZERO,
        memory_bytes: megabytes * MEGABYTE,
        occupied_bytes: megabytes * MEGABYTE / 2,
    }
}

struct Computer {
    folder: tempfile::TempDir,
    runs: Runs,
}

impl Computer {
    fn new() -> Self {
        Self {
            folder: tempfile::tempdir().unwrap(),
            runs: Runs::default(),
        }
    }

    fn home(&self) -> Home {
        Home::at(self.folder.path())
    }

    fn tell(&mut self, at: &str, told: Told, all: Vec<Process>) -> Result<Run, Refusal> {
        let home = self.home();
        self.runs.tell(told, time(at), || Processes::of(all), &home)
    }

    fn start(&mut self, at: &str, all: Vec<Process>) {
        self.tell(at, build(), all).unwrap();
    }

    fn look(&mut self, at: &str, all: Vec<Process>) {
        let home = self.home();
        self.runs
            .look(time(at), &Processes::of(all), &home)
            .unwrap();
    }

    fn day(&self) -> Vec<Run> {
        self.between(time("00:00:00"), time("23:59:59"))
    }

    fn between(&self, from: DateTime<Utc>, to: DateTime<Utc>) -> Vec<Run> {
        self.runs
            .between(&self.home(), from, to, &Page::default())
            .runs
    }
}

fn build() -> Told {
    Told {
        id: "build-1".to_owned(),
        name: Some("Android build".to_owned()),
        pid: Some(SHELL),
        ..Told::default()
    }
}

fn end(exit_code: i64) -> Told {
    Told {
        id: "build-1".to_owned(),
        exit_code: Some(exit_code),
        ..Told::default()
    }
}

#[test]
fn a_run_is_measured_with_everything_it_started() {
    let mut computer = Computer::new();
    computer.start("10:00:00", vec![process(SHELL, 1, 5, 10)]);
    computer.look(
        "10:00:10",
        vec![
            process(SHELL, 1, 5, 10),
            process(200, SHELL, 20, 300),
            process(300, 200, 10, 90),
            process(999, 1, 500, 9_000),
        ],
    );
    let after = vec![process(SHELL, 1, 45, 10)];
    let run = computer.tell("10:00:20", end(3), after).unwrap();
    assert_eq!((run.state, run.exit_code), (State::Ended, Some(3)));
    assert_eq!(run.end, Some(time("10:00:20")));
    let cores = Cores {
        average: 2.0,
        most: 3.0,
    };
    assert_eq!(run.cores, Some(cores));
    let memory = Memory {
        average_bytes: 140 * MEGABYTE,
        most_bytes: 400 * MEGABYTE,
    };
    assert_eq!(run.memory, Some(memory));
    assert_eq!(computer.day(), [run]);
}

#[test]
fn saying_the_same_again_changes_nothing() {
    let mut computer = Computer::new();
    let all = || vec![process(SHELL, 1, 5, 10)];
    computer.start("10:00:00", all());
    let again = computer.tell("10:01:00", build(), all()).unwrap();
    assert_eq!(again.start, time("10:00:00"));
    assert_eq!(again.state, State::Running);

    let ended = computer.tell("10:02:00", end(0), all()).unwrap();
    assert_eq!(computer.tell("10:03:00", end(1), all()).unwrap(), ended);
    assert_eq!(computer.tell("10:04:00", build(), all()).unwrap(), ended);
    assert_eq!(computer.day(), [ended]);
}

#[test]
fn an_exit_code_told_after_the_process_is_gone_still_counts() {
    let mut computer = Computer::new();
    computer.start("10:00:00", vec![process(SHELL, 1, 5, 10)]);
    computer.look("10:00:05", vec![process(SHELL, 1, 6, 10)]);
    computer.look("10:00:10", vec![]);
    assert_eq!(computer.day()[0].state, State::Running);
    let run = computer.tell("10:00:11", end(2), vec![]).unwrap();
    assert_eq!(run.exit_code, Some(2));
}

#[test]
fn a_run_ends_by_itself_when_its_process_is_gone_or_another_took_its_id() {
    for later in [
        vec![],
        vec![Process {
            started: 2,
            ..process(SHELL, 1, 900, 10)
        }],
    ] {
        let mut computer = Computer::new();
        computer.start("10:00:00", vec![process(SHELL, 1, 5, 10)]);
        computer.look("10:00:05", vec![process(SHELL, 1, 10, 10)]);
        computer.look("10:00:10", later.clone());
        computer.look("10:01:30", later);
        let run = computer.day().remove(0);
        assert_eq!((run.state, run.exit_code), (State::Ended, None));
        assert_eq!(run.end, Some(time("10:00:05")));
        assert_eq!(run.cores.unwrap().average, 1.0);
    }
}

#[test]
fn a_restart_keeps_the_runs_that_go_on() {
    let mut computer = Computer::new();
    computer.start("10:00:00", vec![process(SHELL, 1, 0, 10)]);
    computer.look("10:00:10", vec![process(SHELL, 1, 20, 10)]);
    computer.runs = Runs::open(&computer.home());
    let after = vec![process(SHELL, 1, 40, 10)];
    let run = computer.tell("10:00:20", end(0), after).unwrap();
    assert_eq!(run.start, time("10:00:00"));
    assert_eq!(run.cores.unwrap().average, 2.0);
}

#[test]
fn a_sleep_does_not_thin_out_what_a_run_used() {
    let mut computer = Computer::new();
    computer.start("10:00:00", vec![process(SHELL, 1, 0, 10)]);
    computer.look("10:00:10", vec![process(SHELL, 1, 20, 10)]);
    computer.look("11:00:00", vec![process(SHELL, 1, 21, 10)]);
    let after = vec![process(SHELL, 1, 41, 10)];
    let run = computer.tell("11:00:10", end(0), after).unwrap();
    assert_eq!(run.cores.unwrap().average, 2.0);
}

#[test]
fn a_run_missed_while_the_program_was_off_can_be_told_later_once() {
    let mut computer = Computer::new();
    let missed = || Told {
        id: "turn-7".to_owned(),
        name: Some("Titan's turn".to_owned()),
        reference: Some("task-5cc0e461".to_owned()),
        start: Some("2026-12-22T23:50:00Z".parse().unwrap()),
        end: Some("2026-12-23T00:10:00Z".parse().unwrap()),
        ..Told::default()
    };
    let run = computer.tell("10:00:00", missed(), vec![]).unwrap();
    assert_eq!(run.state, State::Ended);
    assert_eq!((run.cores, run.memory), (None, None));
    computer.tell("10:00:01", missed(), vec![]).unwrap();
    let day = TimeDelta::days(1);
    for (days_ago, count) in [(0, 0), (1, 1), (2, 1), (3, 0)] {
        let from = time("00:00:00") - day * days_ago;
        let found = computer.between(from, from + day);
        assert_eq!(found.len(), count, "{days_ago} days ago");
    }
    let both = computer.between(time("00:00:00") - day * 2, time("00:00:00"));
    assert_eq!(both, [run]);
}

#[test]
fn a_call_that_makes_no_sense_is_refused() {
    let mut computer = Computer::new();
    let mut refused = |told: Told| computer.tell("10:00:00", told, vec![]).unwrap_err();
    assert!(matches!(refused(end(0)), Refusal::Unknown));
    let without_name = Told {
        name: None,
        ..build()
    };
    assert!(matches!(refused(without_name), Refusal::Wrong(_)));
    let without_id = Told {
        id: String::new(),
        ..build()
    };
    assert!(matches!(refused(without_id), Refusal::Wrong(_)));
    let backwards = Told {
        start: Some(time("09:00:00")),
        end: Some(time("08:00:00")),
        ..build()
    };
    assert!(matches!(refused(backwards), Refusal::Wrong(_)));
    let day = TimeDelta::days(1);
    for (start, end) in [(-20_000, 0), (0, 20_000), (1, 2)] {
        let far_off = Told {
            start: Some(time("09:00:00") + day * start),
            end: Some(time("09:30:00") + day * end),
            ..build()
        };
        assert!(matches!(refused(far_off), Refusal::Wrong(_)));
    }
    let still_going = Told {
        start: Some(time("09:00:00") - day * 20_000),
        ..build()
    };
    assert!(matches!(refused(still_going), Refusal::Wrong(_)));
    assert_eq!(computer.day(), []);
}

#[test]
fn the_newest_run_comes_first() {
    let mut computer = Computer::new();
    for (at, id) in [("10:00:00", "a"), ("12:00:00", "b"), ("11:00:00", "c")] {
        let told = Told {
            id: id.to_owned(),
            pid: None,
            ..build()
        };
        computer.tell(at, told, vec![]).unwrap();
    }
    let ids: Vec<String> = computer.day().into_iter().map(|run| run.id).collect();
    assert_eq!(ids, ["b", "c", "a"]);
}

#[test]
fn pages_lead_through_every_run_once() {
    let mut computer = Computer::new();
    for (id, start, end) in [
        ("a", "2026-12-21T09:00:00Z", "2026-12-21T09:01:00Z"),
        (
            "over/midnight",
            "2026-12-21T23:00:00Z",
            "2026-12-23T01:00:00Z",
        ),
        ("days-1", "2026-12-21T22:00:00Z", "2026-12-24T01:00:00Z"),
        ("days-2", "2026-12-21T22:30:00Z", "2026-12-24T02:00:00Z"),
        ("b", "2026-12-23T10:00:00Z", "2026-12-23T10:01:00Z"),
        ("same-start", "2026-12-23T10:00:00Z", "2026-12-23T10:02:00Z"),
        ("c", "2026-12-24T08:00:00Z", "2026-12-24T08:01:00Z"),
    ] {
        let over = Told {
            id: id.to_owned(),
            pid: None,
            start: Some(start.parse().unwrap()),
            end: Some(end.parse().unwrap()),
            ..build()
        };
        computer.tell("10:00:00", over, vec![]).unwrap();
    }
    let goes_on = Told {
        pid: None,
        ..build()
    };
    computer.tell("10:00:00", goes_on, vec![]).unwrap();

    let (from, to) = (time("00:00:00") - TimeDelta::days(9), time("23:00:00"));
    let all = [
        "build-1",
        "c",
        "same-start",
        "b",
        "over/midnight",
        "days-2",
        "days-1",
        "a",
    ];
    for limit in 1..=all.len() {
        let mut page = Page {
            limit: Some(limit),
            before: None,
        };
        let mut ids = Vec::new();
        loop {
            let found = computer.runs.between(&computer.home(), from, to, &page);
            assert!((1..=limit).contains(&found.runs.len()));
            ids.extend(found.runs.into_iter().map(|run| run.id));
            let Some(older) = found.older else {
                break;
            };
            page.before = Some(older.to_string().parse().unwrap());
        }
        assert_eq!(ids, all, "{limit} at a time");
    }
}

#[test]
fn what_a_run_uses_now_follows_every_look() {
    let mut computer = Computer::new();
    computer.start("10:00:00", vec![process(SHELL, 1, 0, 10)]);
    computer.look("10:00:10", vec![process(SHELL, 1, 30, 400)]);
    let using = computer.runs.using("build-1").unwrap();
    assert_eq!((using.cores, using.memory_bytes), (3.0, 400 * MEGABYTE));
    assert_eq!(using.occupied_bytes, 200 * MEGABYTE);
    computer.look("10:00:20", vec![process(SHELL, 1, 30, 20)]);
    let using = computer.runs.using("build-1").unwrap();
    assert_eq!((using.cores, using.memory_bytes), (0.0, 20 * MEGABYTE));
    computer.look("10:00:25", vec![process(SHELL, 1, 3, 20)]);
    computer.look("10:00:27", vec![process(SHELL, 1, 7, 20)]);
    assert_eq!(computer.runs.using("build-1").unwrap().cores, 2.0);
    computer.tell("10:00:30", end(0), vec![]).unwrap();
    assert!(computer.runs.using("build-1").is_none());
}

#[test]
fn the_last_runs_of_a_name_are_the_newest_three_that_were_measured() {
    let mut computer = Computer::new();
    for number in 1..=5 {
        let id = number.to_string();
        let told = Told {
            id: id.clone(),
            pid: (number != 4).then_some(SHELL),
            name: Some(if number == 5 { "Lint" } else { "Tests" }.to_owned()),
            ..Told::default()
        };
        let at = format!("10:0{number}:00");
        let all = || vec![process(SHELL, 1, 5, 10)];
        computer.tell(&at, told, all()).unwrap();
        let ended = Told { id, ..end(0) };
        computer.tell(&at, ended, all()).unwrap();
    }
    let last = |today: &str| {
        let runs = last_named(&computer.home(), "Tests", today.parse().unwrap());
        runs.into_iter().map(|run| run.id).collect::<Vec<_>>()
    };
    assert_eq!(last("2026-12-24"), ["3", "2", "1"]);
    assert_eq!(last("2027-01-08"), [""; 0]);
}

#[test]
fn a_run_over_midnight_is_one_of_the_last_runs_and_not_two() {
    let mut computer = Computer::new();
    let all = || vec![process(SHELL, 1, 5, 10)];
    let over_midnight = Told {
        start: Some(time("00:00:00") - TimeDelta::hours(1)),
        ..build()
    };
    computer.tell("10:00:00", over_midnight, all()).unwrap();
    computer.tell("10:01:00", end(0), all()).unwrap();
    let today = time("11:00:00").date_naive();
    let last = last_named(&computer.home(), "Android build", today);
    assert_eq!(last.len(), 1);
}

#[test]
fn a_reading_from_before_a_run_began_does_not_end_it() {
    let mut computer = Computer::new();
    computer.start("10:00:05", vec![process(SHELL, 1, 5, 10)]);
    computer.look("10:00:03", vec![]);
    computer.look("10:01:30", vec![process(SHELL, 1, 6, 10)]);
    assert_eq!(computer.day()[0].state, State::Running);
}

#[test]
fn a_run_from_a_clock_that_is_ahead_has_taken_no_time_yet() {
    let mut computer = Computer::new();
    let ahead = Told {
        start: Some(time("10:00:30")),
        pid: None,
        ..build()
    };
    computer.tell("10:00:00", ahead, vec![]).unwrap();
    let text = table::of_runs(&computer.day(), time("10:00:00"));
    assert!(text.contains(" 0 s so far "), "{text}");
}
