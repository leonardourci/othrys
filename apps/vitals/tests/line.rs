use chrono::{DateTime, TimeDelta, Utc};
use othrys_vitals::{
    history::CoresUsed,
    home::Home,
    line::{
        looks_in, Action, Alone, Asked, Change, Job, Machine, Needs, Refusal, State, WaitingLine,
        WaitsFor,
    },
    log,
    processes::{Process, Processes},
    reading::Space,
    runs::{Cores, Memory, Run, Using},
};
use serde_json::Value;
use std::{collections::HashMap, fs, time::Duration};

const GIGABYTE: u64 = 1024 * 1024 * 1024;
const TEN_MINUTES: usize = 120;
const HALF_AN_HOUR: usize = 360;

struct Computer {
    folder: tempfile::TempDir,
    line: WaitingLine,
    now: DateTime<Utc>,
    pids: Vec<u32>,
    looks_in_one: u32,
    using: HashMap<String, Using>,
    cpu: HashMap<u32, Duration>,
    cores_in_use: f64,
    memory_in_use: u64,
}

fn asked(id: &str, cores: f64, gigabytes: u64) -> Asked {
    Asked {
        needs: Needs {
            cores: Some(cores),
            memory_bytes: Some(gigabytes * GIGABYTE),
            disk_bytes: None,
        },
        ..unknown(id)
    }
}

fn unknown(id: &str) -> Asked {
    Asked {
        id: id.to_owned(),
        name: format!("Job {id}"),
        pid: id.bytes().map(u32::from).sum(),
        ..Asked::default()
    }
}

impl Computer {
    fn new() -> Self {
        Self {
            folder: tempfile::tempdir().unwrap(),
            line: WaitingLine::default(),
            now: "2026-12-25T10:00:00Z".parse().unwrap(),
            pids: Vec::new(),
            looks_in_one: 1,
            using: HashMap::new(),
            cpu: HashMap::new(),
            cores_in_use: 2.0,
            memory_in_use: 8,
        }
    }

    fn home(&self) -> Home {
        Home::at(self.folder.path())
    }

    fn machine(&self) -> Machine {
        let space = |total: u64, used: u64| Space {
            total_bytes: total * GIGABYTE,
            used_bytes: used * GIGABYTE,
        };
        Machine {
            cores: Some(CoresUsed {
                total: 16,
                in_use: self.cores_in_use,
            }),
            memory: Some(space(32, self.memory_in_use)),
            disk: Some(space(100, 40)),
        }
    }

    fn try_ask(&mut self, asked: Asked, last_runs: Vec<Run>) -> Result<Job, Refusal> {
        self.pids.push(asked.pid);
        let (home, machine) = (self.home(), self.machine());
        let using = |id: &str| self.using.get(id).copied();
        self.line
            .ask(asked, self.now, || last_runs, || machine, using, &home)
    }

    fn ask(&mut self, asked: Asked) -> Job {
        self.try_ask(asked, Vec::new()).unwrap()
    }

    fn look(&mut self) {
        for (id, using) in &self.using {
            let cpu = self.cpu.entry(unknown(id).pid).or_default();
            *cpu += Duration::from_secs(5).mul_f64(using.cores);
        }
        let processes = self.pids.iter().map(|id| Process {
            id: *id,
            parent: 1,
            started: 1,
            name: "sh".to_owned(),
            own: self.cpu.get(id).copied().unwrap_or_default(),
            ended_children: Duration::ZERO,
            memory_bytes: 0,
            occupied_bytes: 0,
        });
        let processes = Processes::of(processes.collect());
        let (home, machine) = (self.home(), self.machine());
        let using = |id: &str| self.using.get(id).copied();
        let looks = self.looks_in_one;
        self.line
            .look(&processes, &machine, using, looks, self.now, &home);
        self.now += TimeDelta::seconds(5);
    }

    fn looks(&mut self, count: usize) {
        for _ in 0..count {
            for job in self.line.shown().waiting {
                let asked = Asked {
                    id: job.id,
                    name: job.name,
                    pid: job.pid,
                    position: job.position,
                    ..Asked::default()
                };
                self.pids.retain(|pid| *pid != asked.pid);
                self.ask(asked);
            }
            self.look();
        }
    }

    fn end(&mut self, id: &str) {
        assert!(self.line.end(id));
        self.look();
    }

    fn change(&mut self, id: &str, action: Action) -> Result<(), Refusal> {
        let (home, machine) = (self.home(), self.machine());
        let change = Change {
            id: id.to_owned(),
            action,
        };
        let using = |id: &str| self.using.get(id).copied();
        let who = "this_computer";
        self.line
            .change(&change, who, || machine, using, self.now, &home)
            .map(drop)
    }

    fn uses(&mut self, id: &str, cores: f64, gigabytes: u64) {
        let using = Using {
            cores,
            memory_bytes: gigabytes * GIGABYTE,
            occupied_bytes: gigabytes * GIGABYTE,
        };
        self.using.insert(id.to_owned(), using);
    }

    fn compress(&mut self, id: &str, gigabytes: u64) {
        let using = self.using.get_mut(id).unwrap();
        using.occupied_bytes = gigabytes * GIGABYTE;
    }

    fn kill(&mut self, id: &str) {
        let pid = unknown(id).pid;
        self.pids.retain(|other| *other != pid);
    }

    fn running(&self) -> Vec<String> {
        let running = self.line.shown().running;
        running.into_iter().map(|job| job.id).collect()
    }

    fn waiting(&self) -> Vec<String> {
        let waiting = self.line.shown().waiting;
        waiting.into_iter().map(|job| job.id).collect()
    }

    fn log(&self) -> Vec<[String; 3]> {
        log::saved(&self.home())
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap())
            .map(|line| {
                ["action", "name", "correlationId"]
                    .map(|field| line[field].as_str().unwrap_or_default().to_owned())
            })
            .collect()
    }
}

#[test]
fn what_fits_beside_the_others_starts_at_once_and_the_next_waits_for_what_is_missing() {
    let mut computer = Computer::new();
    assert_eq!(computer.ask(asked("a", 4.0, 10)).state, State::Running);
    assert_eq!(computer.ask(asked("b", 4.0, 10)).state, State::Running);
    let third = computer.ask(asked("c", 4.0, 10));
    assert_eq!(third.state, State::Waiting);
    assert_eq!(third.waits_for, Some(WaitsFor::Memory));
    assert_eq!(third.position, Some(1));
    computer.look();
    assert_eq!(computer.running(), ["a", "b"]);
    computer.end("a");
    assert_eq!(computer.running(), ["b", "c"]);
}

#[test]
fn ten_jobs_in_the_same_second_do_not_all_fit() {
    let mut computer = Computer::new();
    for id in ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"] {
        computer.ask(asked(id, 4.0, 1));
    }
    assert_eq!(computer.running(), ["a", "b", "c"]);
    assert_eq!(computer.waiting().len(), 7);
    assert_eq!(
        computer.line.shown().waiting[0].waits_for,
        Some(WaitsFor::Cores)
    );
}

#[test]
fn what_a_job_really_uses_is_not_counted_twice() {
    let mut computer = Computer::new();
    computer.ask(asked("a", 4.0, 10));
    computer.uses("a", 4.0, 10);
    computer.cores_in_use = 6.0;
    computer.memory_in_use = 18;
    assert_eq!(computer.ask(asked("b", 4.0, 14)).state, State::Running);
}

#[test]
fn compressed_memory_of_a_job_does_not_hide_what_others_use() {
    let mut computer = Computer::new();
    computer.ask(asked("a", 4.0, 10));
    computer.uses("a", 4.0, 10);
    computer.compress("a", 2);
    computer.memory_in_use = 8 + 2 + 3;
    let next = computer.ask(asked("b", 1.0, 14));
    assert_eq!(next.waits_for, Some(WaitsFor::Memory));
}

#[test]
fn more_than_was_promised_counts_too() {
    let mut computer = Computer::new();
    computer.ask(asked("a", 4.0, 2));
    computer.uses("a", 4.0, 20);
    computer.memory_in_use = 28;
    let next = computer.ask(asked("b", 1.0, 6));
    assert_eq!(next.waits_for, Some(WaitsFor::Memory));
}

#[test]
fn disk_counts_as_promised_until_the_job_ends() {
    let mut computer = Computer::new();
    let with_disk = |id: &str| {
        let mut asked = asked(id, 1.0, 1);
        asked.needs.disk_bytes = Some(35 * GIGABYTE);
        asked
    };
    computer.ask(with_disk("a"));
    let second = computer.ask(with_disk("b"));
    assert_eq!(second.waits_for, Some(WaitsFor::Disk));
    computer.end("a");
    assert_eq!(computer.running(), ["b"]);
}

#[test]
fn a_small_job_passes_a_large_one_but_not_for_ever() {
    let mut computer = Computer::new();
    computer.ask(asked("busy", 2.0, 12));
    computer.ask(asked("large", 2.0, 18));
    for id in ["1", "2", "3", "4", "5"] {
        assert_eq!(computer.ask(asked(id, 1.0, 1)).state, State::Running);
    }
    let sixth = computer.ask(asked("6", 1.0, 1));
    assert_eq!(sixth.waits_for, Some(WaitsFor::Turn));
    computer.end("busy");
    assert_eq!(computer.running(), ["large", "1", "2", "3", "4", "5", "6"]);
}

#[test]
fn many_that_could_start_at_once_do_not_pass_a_large_job_together() {
    let mut computer = Computer::new();
    computer.ask(unknown("alone"));
    computer.ask(asked("large", 1.0, 28));
    for id in ["1", "2", "3", "4", "5", "6", "7"] {
        computer.ask(asked(id, 0.1, 1));
    }
    computer.memory_in_use = 10;
    computer.end("alone");
    assert_eq!(computer.running(), ["1", "2", "3", "4", "5"]);
    assert_eq!(computer.waiting(), ["large", "6", "7"]);
}

#[test]
fn a_job_whose_process_cannot_be_seen_keeps_its_place_and_its_time() {
    let mut computer = Computer::new();
    computer.cores_in_use = 15.0;
    computer.ask(asked("a", 4.0, 1));
    for _ in 0..TEN_MINUTES {
        computer.kill("a");
        let again = Asked {
            position: Some(1),
            ..asked("a", 4.0, 1)
        };
        computer.ask(again);
        computer.kill("a");
        computer.look();
    }
    let said: Vec<String> = computer
        .log()
        .into_iter()
        .map(|[action, ..]| action)
        .collect();
    assert_eq!(said, ["wait", "start"]);
}

#[test]
fn a_job_nobody_knows_takes_its_turn_alone() {
    let mut computer = Computer::new();
    computer.ask(asked("a", 1.0, 1));
    let second = computer.ask(unknown("b"));
    assert_eq!(second.alone, Some(Alone::UnknownNeeds));
    assert_eq!(second.waits_for, Some(WaitsFor::Turn));
    computer.end("a");
    assert_eq!(computer.running(), ["b"]);
    let third = computer.ask(asked("c", 1.0, 1));
    assert_eq!(third.waits_for, Some(WaitsFor::Turn));
    computer.end("b");
    assert_eq!(computer.running(), ["c"]);
}

#[test]
fn a_job_that_wants_more_than_there_is_runs_alone_even_on_a_busy_computer() {
    let mut computer = Computer::new();
    computer.cores_in_use = 16.0;
    computer.memory_in_use = 31;
    let job = computer.ask(asked("a", 4.0, 64));
    assert_eq!(job.alone, Some(Alone::AllThereIs));
    assert_eq!(job.state, State::Running);
}

#[test]
fn what_is_not_said_comes_from_the_last_runs_of_the_name() {
    let run = |cores: f64, gigabytes: u64| Run {
        id: "old".to_owned(),
        name: "Job a".to_owned(),
        kind: None,
        reference: None,
        pid: None,
        state: othrys_vitals::runs::State::Ended,
        start: Utc::now(),
        end: None,
        exit_code: Some(0),
        cores: Some(Cores {
            average: cores,
            most: 16.0,
        }),
        memory: Some(Memory {
            average_bytes: GIGABYTE,
            most_bytes: gigabytes * GIGABYTE,
        }),
    };
    let mut computer = Computer::new();
    let runs = vec![run(2.0, 3), run(6.0, 5), run(1.0, 1)];
    let job = computer.try_ask(unknown("a"), runs.clone()).unwrap();
    assert_eq!(job.alone, None);
    assert_eq!(job.needs.cores, Some(6.0));
    assert_eq!(job.needs.memory_bytes, Some(5 * GIGABYTE));
    let mut said = unknown("b");
    said.needs.cores = Some(1.0);
    let job = computer.try_ask(said, runs).unwrap();
    assert_eq!(job.needs.cores, Some(1.0));
    assert_eq!(job.needs.memory_bytes, Some(5 * GIGABYTE));
}

#[test]
fn a_job_waits_ten_minutes_for_other_programs_and_then_starts() {
    let mut computer = Computer::new();
    computer.cores_in_use = 15.0;
    computer.ask(asked("a", 4.0, 1));
    computer.ask(asked("b", 4.0, 1));
    computer.looks(TEN_MINUTES - 1);
    assert_eq!(computer.running(), [""; 0]);
    computer.looks(1);
    assert_eq!(computer.running(), ["a"]);
    let started = ["start", "waited_long_enough", "a"].map(str::to_owned);
    assert!(computer.log().contains(&started));
}

#[test]
fn a_late_look_counts_for_those_it_missed() {
    let seconds = |seconds| looks_in(Duration::from_secs(seconds));
    assert_eq!([0, 5, 6, 11, 15, 3_600].map(seconds), [1, 1, 1, 2, 3, 4]);

    let mut computer = Computer::new();
    computer.cores_in_use = 15.0;
    computer.looks_in_one = 3;
    computer.ask(asked("a", 4.0, 1));
    computer.looks(TEN_MINUTES / 3 - 1);
    assert_eq!(computer.running(), [""; 0]);
    computer.looks(1);
    assert_eq!(computer.running(), ["a"]);
}

#[test]
fn a_job_started_after_the_processes_were_read_keeps_its_place() {
    let mut computer = Computer::new();
    computer.ask(asked("a", 4.0, 20));
    computer.kill("a");
    computer.look();
    assert_eq!(computer.running(), ["a"]);
    for _ in 0..6 {
        computer.look();
    }
    assert!(computer.line.is_empty());
}

#[test]
fn a_job_that_hangs_keeps_no_room_until_it_works_again() {
    let mut computer = Computer::new();
    computer.ask(asked("hangs", 10.0, 20));
    computer.uses("hangs", 0.01, 2);
    computer.memory_in_use = 10;
    computer.ask(asked("next", 8.0, 10));
    computer.looks(TEN_MINUTES - 1);
    assert_eq!(computer.running(), ["hangs"]);
    computer.looks(1);
    assert_eq!(computer.running(), ["hangs", "next"]);
    assert!(computer
        .log()
        .contains(&["idle", "", "hangs"].map(str::to_owned)));

    computer.cpu.clear();
    computer.looks(1);
    let losing_a_child_is_work = ["works_again", "", "hangs"].map(str::to_owned);
    assert!(computer.log().contains(&losing_a_child_is_work));

    computer.uses("hangs", 3.0, 2);
    computer.looks(1);
    let after = computer.ask(asked("after", 1.0, 5));
    assert_eq!(after.waits_for, Some(WaitsFor::Memory));
}

#[test]
fn a_line_that_stands_still_says_so_until_it_moves() {
    let mut computer = Computer::new();
    computer.ask(asked("long", 4.0, 20));
    computer.uses("long", 4.0, 20);
    computer.memory_in_use = 28;
    computer.ask(asked("next", 4.0, 20));
    let since = computer.now;
    computer.looks(HALF_AN_HOUR - 1);
    assert_eq!(computer.line.shown().stuck_since, None);
    computer.looks(1);
    assert_eq!(computer.line.shown().stuck_since, Some(since));
    computer.memory_in_use = 8;
    computer.end("long");
    assert_eq!(computer.line.shown().stuck_since, None);
    let said: Vec<String> = computer
        .log()
        .into_iter()
        .map(|[action, ..]| action)
        .collect();
    assert_eq!(said, ["start", "wait", "stuck", "start", "back"]);
}

#[test]
fn a_place_is_given_back_when_its_process_is_gone_or_another_took_its_id() {
    let mut computer = Computer::new();
    computer.ask(asked("a", 4.0, 20));
    computer.ask(asked("b", 4.0, 20));
    computer.ask(asked("c", 4.0, 20));
    computer.look();
    computer.kill("b");
    computer.look();
    assert_eq!(computer.waiting(), ["c"]);
    computer.kill("a");
    computer.look();
    assert_eq!(computer.running(), ["c"]);

    let other = Process {
        id: unknown("c").pid,
        parent: 1,
        started: 2,
        name: "sh".to_owned(),
        own: Duration::ZERO,
        ended_children: Duration::ZERO,
        memory_bytes: 0,
        occupied_bytes: 0,
    };
    let (home, machine) = (computer.home(), computer.machine());
    let processes = Processes::of(vec![other]);
    computer
        .line
        .look(&processes, &machine, |_| None, 1, computer.now, &home);
    assert!(computer.line.is_empty());
}

#[test]
fn a_job_that_no_longer_asks_holds_nobody_back() {
    let mut computer = Computer::new();
    computer.ask(asked("a", 4.0, 20));
    computer.ask(asked("silent", 4.0, 20));
    for _ in 0..7 {
        computer.look();
    }
    assert_eq!(computer.waiting(), [""; 0]);
    assert!(computer
        .log()
        .contains(&["silent", "", "silent"].map(str::to_owned)));
}

#[test]
fn a_clock_that_jumps_changes_neither_order_nor_waiting() {
    for jump in [TimeDelta::days(400), TimeDelta::days(-400)] {
        let mut computer = Computer::new();
        computer.ask(asked("a", 4.0, 20));
        computer.ask(asked("b", 4.0, 20));
        computer.now += jump;
        computer.ask(asked("c", 4.0, 20));
        computer.looks(3);
        assert_eq!(computer.waiting(), ["b", "c"]);
        assert_eq!(computer.running(), ["a"]);
        computer.end("a");
        assert_eq!(computer.running(), ["b"]);
    }
}

#[test]
fn a_restart_keeps_the_order_and_what_was_promised() {
    let mut computer = Computer::new();
    computer.ask(asked("a", 4.0, 20));
    computer.ask(asked("b", 4.0, 20));
    computer.ask(asked("c", 4.0, 20));
    computer.look();
    let saved = fs::read_to_string(computer.folder.path().join("line.json")).unwrap();
    assert!(!saved.contains(r#""process":null"#), "{saved}");
    computer.line = WaitingLine::open(&computer.home());
    computer.looks(3);
    assert_eq!(computer.running(), ["a"]);
    assert_eq!(computer.waiting(), ["b", "c"]);
}

#[test]
fn a_damaged_line_is_built_again_in_the_old_order() {
    let mut computer = Computer::new();
    fs::write(computer.folder.path().join("line.json"), "[{\"job\":").unwrap();
    computer.line = WaitingLine::open(&computer.home());
    assert_eq!(computer.log()[0][0], "read");
    for (id, position) in [("c", 3), ("a", 1), ("c", 2), ("d", 4), ("b", 2)] {
        let back = Asked {
            position: Some(position),
            ..asked(id, 4.0, 20)
        };
        assert_eq!(computer.ask(back).state, State::Waiting);
    }
    assert_eq!(computer.waiting(), ["a", "b", "c", "d"]);
    computer.look();
    computer.look();
    assert_eq!(computer.running(), [""; 0]);
    computer.look();
    assert_eq!(computer.running(), ["a"]);
    for next in ["b", "c", "d"] {
        let before = computer.running().remove(0);
        computer.end(&before);
        assert_eq!(computer.running(), [next]);
    }
}

#[test]
fn a_line_that_cannot_be_saved_goes_on_and_is_saved_later() {
    let mut computer = Computer::new();
    let file = computer.folder.path().join("line.json");
    fs::create_dir(&file).unwrap();
    fs::write(file.join("in-the-way"), "").unwrap();
    computer.ask(asked("a", 4.0, 20));
    computer.ask(asked("b", 4.0, 20));
    computer.end("a");
    assert_eq!(computer.running(), ["b"]);
    let failures = |computer: &Computer| {
        let log = computer.log().into_iter();
        log.filter(|[action, ..]| action == "save").count()
    };
    assert_eq!(failures(&computer), 1);
    let left_behind = fs::read_dir(computer.folder.path()).unwrap();
    let is_unfinished = |name: &str| name.ends_with(".tmp");
    assert!(!left_behind
        .map(|entry| entry.unwrap().file_name())
        .any(|name| is_unfinished(name.to_str().unwrap())));

    fs::remove_dir_all(&file).unwrap();
    computer.look();
    let mut again = WaitingLine::open(&computer.home());
    std::mem::swap(&mut computer.line, &mut again);
    assert_eq!(computer.running(), ["b"]);
}

#[test]
fn now_skips_the_line_and_still_counts() {
    let mut computer = Computer::new();
    computer.ask(asked("a", 4.0, 20));
    let urgent = Asked {
        now: true,
        ..asked("b", 4.0, 20)
    };
    assert_eq!(computer.ask(urgent).state, State::Running);
    computer.end("a");
    let next = computer.ask(asked("c", 4.0, 10));
    assert_eq!(next.waits_for, Some(WaitsFor::Memory));
}

#[test]
fn a_computer_that_says_nothing_holds_nobody_back() {
    let mut computer = Computer::new();
    let home = computer.home();
    for id in ["a", "b"] {
        let machine = Machine::default;
        let job = computer
            .line
            .ask(
                asked(id, 40.0, 400),
                computer.now,
                Vec::new,
                machine,
                |_| None,
                &home,
            )
            .unwrap();
        assert_eq!(job.state, State::Running);
    }
}

#[test]
fn a_call_that_makes_no_sense_is_refused() {
    let mut computer = Computer::new();
    for wrong in [
        unknown(""),
        unknown("a b"),
        unknown(&"a".repeat(201)),
        Asked {
            name: "two\nlines".to_owned(),
            ..unknown("a")
        },
        Asked {
            name: String::new(),
            ..unknown("a")
        },
        Asked {
            pid: 0,
            ..unknown("a")
        },
        asked("a", -1.0, 1),
    ] {
        let refused = computer.try_ask(wrong, Vec::new());
        assert!(matches!(refused, Err(Refusal::Wrong(_))), "{refused:?}");
    }
    assert!(computer.line.is_empty());
}

fn four_with_one_running() -> Computer {
    let mut computer = Computer::new();
    for id in ["a", "b", "c", "d"] {
        computer.ask(asked(id, 4.0, 20));
    }
    computer
}

fn before(other: &str) -> Action {
    Action::MoveBefore {
        before: other.to_owned(),
    }
}

#[test]
fn a_waiting_job_can_be_moved_and_the_new_order_outlives_a_restart() {
    let mut computer = four_with_one_running();
    computer.change("d", Action::ToFront).unwrap();
    assert_eq!(computer.waiting(), ["d", "b", "c"]);
    computer.change("d", before("c")).unwrap();
    assert_eq!(computer.waiting(), ["b", "d", "c"]);
    computer.change("c", before("d")).unwrap();
    assert_eq!(computer.waiting(), ["b", "c", "d"]);
    computer.change("c", before("c")).unwrap();
    computer.change("c", Action::ToFront).unwrap();
    computer.line = WaitingLine::open(&computer.home());
    computer.looks(1);
    assert_eq!(computer.waiting(), ["c", "b", "d"]);
    computer.end("a");
    assert_eq!(computer.running(), ["c"]);
}

#[test]
fn moving_a_job_while_the_first_one_starts_loses_nobody() {
    let mut computer = four_with_one_running();
    assert!(computer.line.end("a"));
    computer.change("d", Action::ToFront).unwrap();
    assert_eq!(computer.running(), ["d"]);
    assert!(matches!(
        computer.change("d", Action::ToFront),
        Err(Refusal::NotWaiting)
    ));
    assert!(matches!(
        computer.change("b", before("d")),
        Err(Refusal::NotWaiting)
    ));
    computer.end("d");
    computer.end("b");
    assert_eq!(computer.running(), ["c"]);
}

#[test]
fn start_now_needs_no_room() {
    let mut computer = four_with_one_running();
    computer.change("c", Action::StartNow).unwrap();
    assert_eq!(computer.running(), ["a", "c"]);
    assert_eq!(computer.waiting(), ["b", "d"]);
}

#[test]
fn a_removed_job_hears_it_and_holds_nobody_back() {
    let mut computer = four_with_one_running();
    computer.change("b", Action::Remove).unwrap();
    assert_eq!(computer.waiting(), ["c", "d"]);
    computer.line = WaitingLine::open(&computer.home());
    assert_eq!(computer.ask(asked("b", 4.0, 20)).state, State::Removed);
    computer.end("a");
    assert_eq!(computer.running(), ["c"]);
    let said = ["remove", "this_computer", "b"].map(str::to_owned);
    assert!(computer.log().contains(&said));
    assert!(matches!(
        computer.change("b", Action::StartNow),
        Err(Refusal::NotWaiting)
    ));
}
