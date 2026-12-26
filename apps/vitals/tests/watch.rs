use chrono::{DateTime, TimeDelta, Utc};
use othrys_vitals::{
    history::{self, Minute},
    home::Home,
    log, name,
    reading::Space,
    sample::{CoreTimes, HeatSample, HeatSignal, HeatState, Sample},
    table,
    watch::Watch,
};
use serde_json::{json, Value};
use std::fs;

struct Computer {
    folder: tempfile::TempDir,
    watch: Watch,
    at: DateTime<Utc>,
    every: TimeDelta,
    ticks: u64,
}

impl Computer {
    fn starting(at: &str) -> Self {
        Self {
            folder: tempfile::tempdir().unwrap(),
            watch: Watch::new(half_full),
            at: at.parse().unwrap(),
            every: TimeDelta::seconds(5),
            ticks: 0,
        }
    }

    fn home(&self) -> Home {
        Home::at(self.folder.path())
    }

    fn run(&mut self, seconds: i64, celsius: Option<f64>, state: HeatState) {
        for _ in 0..seconds / 5 {
            self.ticks += 100;
            let half_busy = CoreTimes {
                busy: self.ticks / 2,
                total: self.ticks,
            };
            let sample = Sample {
                at: self.at,
                cores: vec![half_busy; 4],
                heat: HeatSample {
                    celsius,
                    limit_celsius: None,
                    signal: Some(HeatSignal::State(state)),
                },
                battery: None,
            };
            self.watch.add(sample, &self.home());
            self.at += self.every;
        }
    }

    fn sleep(&mut self, minutes: i64) {
        self.at += TimeDelta::minutes(minutes);
    }

    fn minutes(&self) -> Vec<Minute> {
        let day = TimeDelta::days(1);
        history::minutes(&self.home(), self.at - day, self.at + day).collect()
    }

    fn log(&self) -> Vec<Value> {
        log::saved(&self.home())
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }
}

fn half_full() -> Option<Space> {
    Some(Space {
        total_bytes: 100,
        used_bytes: 50,
    })
}

fn nearly_full() -> Option<Space> {
    Some(Space {
        total_bytes: 100,
        used_bytes: 90,
    })
}

fn clock(minutes: &[Minute]) -> Vec<String> {
    minutes
        .iter()
        .map(|minute| minute.at.format("%H:%M:%S").to_string())
        .collect()
}

#[test]
fn every_minute_watched_from_its_start_is_kept() {
    let mut computer = Computer::starting("2026-12-24T10:00:30Z");
    computer.run(155, Some(60.0), HeatState::Normal);
    let minutes = computer.minutes();
    assert_eq!(clock(&minutes), ["10:01:00", "10:02:00"]);
    assert_eq!(minutes[0].cores.total, 4);
    assert_eq!(minutes[0].cores.in_use, 2.0);
    assert_eq!(minutes[0].heat.celsius, Some(60.0));
}

#[test]
fn starting_after_a_minute_begins_does_not_save_that_minute() {
    let mut computer = Computer::starting("2026-12-24T10:00:04Z");
    computer.run(125, Some(60.0), HeatState::Normal);
    assert_eq!(clock(&computer.minutes()), ["10:01:00"]);
}

#[test]
fn no_minute_is_lost_when_readings_come_late() {
    for late in [30, 9_700] {
        let mut computer = Computer::starting("2026-12-24T10:00:00Z");
        computer.every += TimeDelta::milliseconds(late);
        computer.run(1_000, Some(60.0), HeatState::Normal);
        let last = computer.at - computer.every;
        let minutes = computer.minutes();
        let whole = (last - minutes[0].at).num_minutes();
        assert_eq!(minutes.len() as i64, whole, "{late} ms late");
    }
}

#[test]
fn the_busiest_programs_are_kept_unless_a_setting_says_no() {
    for (setting, is_kept) in [("{}", true), (r#"{"busiestPrograms": false}"#, false)] {
        let mut computer = Computer::starting("2026-12-24T10:00:00Z");
        fs::write(computer.folder.path().join("settings.json"), setting).unwrap();
        computer.run(125, Some(60.0), HeatState::Normal);
        let minutes = computer.minutes();
        assert!(minutes[0].busiest.is_none());
        assert_eq!(minutes[1].busiest.is_some(), is_kept);
    }
}

#[test]
fn the_first_minute_after_a_pause_names_no_programs() {
    let mut computer = Computer::starting("2026-12-24T10:00:00Z");
    computer.run(125, Some(60.0), HeatState::Normal);
    computer.sleep(60);
    computer.run(180, Some(60.0), HeatState::Normal);
    let named = computer.minutes();
    let named: Vec<bool> = named
        .iter()
        .map(|minute| minute.busiest.is_some())
        .collect();
    assert_eq!(named, [false, true, false, true]);
}

#[test]
fn a_computer_that_slept_leaves_a_gap() {
    let mut computer = Computer::starting("2026-12-24T10:00:00Z");
    computer.run(90, Some(60.0), HeatState::Normal);
    assert!(computer.watch.now(computer.at, &computer.home()).is_some());
    computer.sleep(60);
    assert!(computer.watch.now(computer.at, &computer.home()).is_none());
    computer.run(5, Some(40.0), HeatState::Normal);
    assert!(computer.watch.now(computer.at, &computer.home()).is_none());
    computer.run(115, Some(40.0), HeatState::Normal);
    let now = computer.watch.now(computer.at, &computer.home()).unwrap();
    assert_eq!(now.cores.in_use, 2.0);
    let minutes = computer.minutes();
    assert_eq!(clock(&minutes), ["10:00:00", "11:02:00"]);
    assert_eq!(minutes[1].heat.celsius, Some(40.0));
}

#[test]
fn heat_is_logged_when_it_begins_and_when_it_ends() {
    let mut computer = Computer::starting("2026-12-24T10:00:00Z");
    computer.run(120, Some(70.0), HeatState::Normal);
    computer.run(180, Some(98.0), HeatState::Hot);
    computer.run(125, Some(70.0), HeatState::Warm);
    let log = computer.log();
    assert_eq!(log.len(), 2);
    assert_eq!(log[0]["operation"], "vitals.hot");
    assert_eq!(log[0]["level"], "warn");
    assert_eq!(log[1]["operation"], "vitals.cool");
    assert_eq!(log[1]["ms"], 180_000);
}

#[test]
fn a_nearly_full_disk_is_noticed_with_the_first_minute() {
    let mut computer = Computer::starting("2026-12-24T10:00:00Z");
    computer.watch = Watch::new(nearly_full);
    computer.run(185, Some(60.0), HeatState::Normal);
    let log = computer.log();
    assert_eq!(log.len(), 1);
    assert_eq!(log[0]["operation"], "vitals.disk");
    assert_eq!(log[0]["action"], "nearly-full");
}

#[test]
fn heat_after_sleep_starts_a_new_period() {
    let mut computer = Computer::starting("2026-12-24T10:00:00Z");
    computer.run(125, Some(98.0), HeatState::Hot);
    computer.sleep(60);
    computer.run(180, Some(98.0), HeatState::Hot);
    computer.run(65, Some(70.0), HeatState::Normal);
    let log = computer.log();
    let hot: Vec<_> = log
        .iter()
        .filter(|line| line["operation"] == "vitals.hot")
        .collect();
    assert_eq!(hot.len(), 2);
    let cool = log
        .iter()
        .find(|line| line["operation"] == "vitals.cool")
        .unwrap();
    assert_eq!(cool["ms"], 120_000);
}

#[test]
fn hot_since_reaches_back_to_the_first_hot_minute() {
    let mut computer = Computer::starting("2026-12-24T10:00:00Z");
    computer.run(120, Some(98.0), HeatState::Hot);
    computer.run(60, Some(70.0), HeatState::Normal);
    computer.run(200, Some(98.0), HeatState::Hot);
    let since = history::hot_since(&computer.home(), computer.at);
    assert_eq!(since.format("%H:%M").to_string(), "10:03");
}

#[test]
fn hot_since_reaches_back_more_than_a_day() {
    let mut computer = Computer::starting("2026-12-24T00:00:00Z");
    computer.run(65, Some(98.0), HeatState::Hot);
    let mut minute = computer.minutes().remove(0);
    let start = minute.at;
    let mut days = std::collections::BTreeMap::<_, String>::new();
    for offset in 0..1500 {
        minute.at = start + TimeDelta::minutes(offset);
        let lines = days.entry(minute.at.date_naive()).or_default();
        lines.push_str(&serde_json::to_string(&minute).unwrap());
        lines.push('\n');
    }
    for (day, lines) in days {
        fs::write(computer.home().day_file("history", day), lines).unwrap();
    }
    assert_eq!(
        history::hot_since(&computer.home(), start + TimeDelta::minutes(1500)),
        start
    );
}

#[test]
fn hot_since_does_not_reach_across_a_gap() {
    let mut computer = Computer::starting("2026-12-24T10:00:00Z");
    computer.run(120, Some(98.0), HeatState::Hot);
    computer.sleep(58);
    computer.run(125, Some(98.0), HeatState::Hot);
    let since = history::hot_since(&computer.home(), computer.at);
    assert_eq!(since.format("%H:%M").to_string(), "11:00");
}

#[test]
fn hot_since_does_not_cross_a_single_missing_minute() {
    let mut computer = Computer::starting("2026-12-24T10:00:00Z");
    computer.run(125, Some(98.0), HeatState::Hot);
    computer.sleep(1);
    computer.run(180, Some(98.0), HeatState::Hot);
    let since = history::hot_since(&computer.home(), computer.at);
    assert_eq!(since.format("%H:%M").to_string(), "10:04");
}

#[test]
fn a_table_row_says_when_only_part_of_it_was_watched() {
    let mut computer = Computer::starting("2026-12-24T10:00:00Z");
    computer.run(125, Some(60.0), HeatState::Normal);
    computer.sleep(180);
    computer.run(3605, Some(60.0), HeatState::Normal);
    let from = "2026-12-24T10:00:00Z".parse().unwrap();
    let to = from + TimeDelta::hours(24);
    let text = table::of(
        "Homelab",
        history::saved(&computer.home(), from, to),
        from,
        to,
    );
    let rows: Vec<&str> = text.lines().skip(2).collect();
    assert!(rows[0].ends_with("GB, 2 min watched"), "{text}");
    assert!(rows[1].ends_with("nothing read: asleep or off"), "{text}");
    assert!(rows[2].ends_with("GB, 57 min watched"), "{text}");
    assert!(rows[3].ends_with("GB, 2 min watched"), "{text}");
    assert!(rows[4].starts_with("Never hot"), "{text}");
}

#[test]
fn a_name_file_written_by_hand_counts() {
    let folder = tempfile::tempdir().unwrap();
    fs::write(folder.path().join("name"), "Homelab\n").unwrap();
    let names = name::names(&Home::at(folder.path()));
    assert_eq!(names.name.as_deref(), Some("Homelab"));
}

#[test]
fn an_out_of_range_retention_does_not_delete_history() {
    let mut computer = Computer::starting("2026-12-24T10:00:00Z");
    let folder = computer.folder.path();
    fs::write(
        folder.join("settings.json"),
        r#"{"keepMinutesDays":4294967295}"#,
    )
    .unwrap();
    fs::create_dir(folder.join("history")).unwrap();
    let history = folder.join("history/2026-01-01.jsonl");
    fs::write(&history, "").unwrap();
    computer.run(5, Some(60.0), HeatState::Normal);
    assert!(history.exists());
}

#[test]
fn simultaneous_names_are_saved_without_sharing_a_temporary_file() {
    let folder = tempfile::tempdir().unwrap();
    let home = Home::at(folder.path());
    std::thread::scope(|scope| {
        let first = scope.spawn(|| name::save(&home, "First"));
        let second = scope.spawn(|| name::save(&home, "Second"));
        first.join().unwrap().unwrap();
        second.join().unwrap().unwrap();
    });
    let saved = name::names(&home).name.unwrap();
    assert!(saved == "First" || saved == "Second");
}

#[test]
fn a_sensor_that_stops_answering_is_logged_once_and_when_it_is_back() {
    let mut computer = Computer::starting("2026-12-24T10:00:00Z");
    computer.run(20, Some(60.0), HeatState::Normal);
    computer.run(20, None, HeatState::Normal);
    computer.run(20, Some(60.0), HeatState::Normal);
    let actions: Vec<Value> = computer
        .log()
        .iter()
        .map(|line| json!([line["operation"], line["name"], line["action"]]))
        .collect();
    assert_eq!(
        actions,
        [
            json!(["vitals.sensor", "degrees", "lost"]),
            json!(["vitals.sensor", "degrees", "back"]),
        ]
    );
}

#[test]
fn days_past_the_limit_go_at_the_start_and_when_a_day_begins() {
    let mut computer = Computer::starting("2026-12-24T23:59:55Z");
    for (folder, days) in [
        ("history", ["2026-11-23", "2026-11-24", "2026-11-25"]),
        ("logs", ["2026-12-16", "2026-12-17", "2026-12-18"]),
    ] {
        let folder = computer.folder.path().join(folder);
        fs::create_dir(&folder).unwrap();
        for day in days {
            fs::write(folder.join(format!("{day}.jsonl")), "").unwrap();
        }
    }
    let days = |computer: &Computer| -> Vec<String> {
        ["history", "logs"]
            .iter()
            .flat_map(|folder| computer.home().day_files(folder))
            .map(|(day, _)| day.to_string())
            .collect()
    };
    computer.run(5, Some(60.0), HeatState::Normal);
    assert_eq!(
        days(&computer),
        ["2026-11-24", "2026-11-25", "2026-12-17", "2026-12-18"]
    );
    computer.run(5, Some(60.0), HeatState::Normal);
    assert_eq!(days(&computer), ["2026-11-25", "2026-12-18"]);
}

fn an_old_day(computer: &Computer) -> std::path::PathBuf {
    let minute = |at: &str, in_use: f64, celsius: f64, state: &str| {
        let line = json!({
            "at": format!("2026-11-01T{at}:00Z"),
            "cores": { "total": 8, "inUse": in_use },
            "heat": { "celsius": celsius, "state": state },
            "memory": { "totalBytes": 100, "usedBytes": 40 },
            "disk": { "totalBytes": 900, "usedBytes": 600 },
        });
        format!("{line}\n")
    };
    let folder = computer.home().create_private("history").unwrap();
    let file = folder.join("2026-11-01.jsonl");
    let text = minute("10:58", 2.0, 60.0, "normal")
        + &minute("10:59", 8.0, 95.0, "hot")
        + &minute("13:00", 1.0, 50.0, "normal")
        + &minute("14:00", 1.0, 50.0, "normal");
    fs::write(&file, text).unwrap();
    file
}

#[test]
fn an_older_day_goes_on_as_hours_for_ever() {
    let mut computer = Computer::starting("2026-12-24T10:00:00Z");
    let minutes = an_old_day(&computer);
    computer.run(5, Some(60.0), HeatState::Normal);
    assert!(!minutes.exists());
    let day = |home: &Home| {
        let from = "2026-11-01T00:00:00Z".parse().unwrap();
        history::saved(home, from, from + TimeDelta::days(1)).hours
    };
    let expected = json!([
        {
            "at": "2026-11-01T10:00:00Z",
            "minutes": 2,
            "cores": { "total": 8, "inUse": 5.0, "most": 8.0 },
            "heat": { "celsius": 77.5, "mostCelsius": 95.0, "hotMinutes": 1 },
            "memory": { "totalBytes": 100, "usedBytes": 40 },
            "disk": { "totalBytes": 900, "usedBytes": 600 },
        },
        {
            "at": "2026-11-01T13:00:00Z",
            "minutes": 1,
            "cores": { "total": 8, "inUse": 1.0, "most": 1.0 },
            "heat": { "celsius": 50.0, "mostCelsius": 50.0, "hotMinutes": 0 },
            "memory": { "totalBytes": 100, "usedBytes": 40 },
            "disk": { "totalBytes": 900, "usedBytes": 600 },
        },
        {
            "at": "2026-11-01T14:00:00Z",
            "minutes": 1,
            "cores": { "total": 8, "inUse": 1.0, "most": 1.0 },
            "heat": { "celsius": 50.0, "mostCelsius": 50.0, "hotMinutes": 0 },
            "memory": { "totalBytes": 100, "usedBytes": 40 },
            "disk": { "totalBytes": 900, "usedBytes": 600 },
        },
    ]);
    assert_eq!(json!(day(&computer.home())), expected);
    let since = history::since(&computer.home()).unwrap();
    assert_eq!(since.to_string(), "2026-11-01 10:00:00 UTC");

    let (from, to) = (since, since + TimeDelta::hours(6));
    let text = table::of(
        "Homelab",
        history::saved(&computer.home(), from, to),
        from,
        to,
    );
    let rows: Vec<&str> = text.lines().skip(2).collect();
    assert_eq!(rows.len(), 5, "{text}");
    assert!(rows[0].contains("5.0 (most 8)"), "{text}");
    assert!(rows[0].ends_with(", 2 min watched"), "{text}");
    assert!(rows[4].starts_with("Hot for 1 minutes"), "{text}");
}

#[test]
fn hours_that_are_saved_are_not_replaced_or_counted_twice() {
    let mut computer = Computer::starting("2026-12-24T10:00:00Z");
    an_old_day(&computer);
    computer.run(5, Some(60.0), HeatState::Normal);
    let hours = computer.folder.path().join("hours/2026-11-01.jsonl");
    let saved = fs::read_to_string(&hours).unwrap();
    let left_behind = an_old_day(&computer);
    fs::write(&left_behind, &fs::read(&left_behind).unwrap()[..200]).unwrap();
    let from = "2026-11-01T00:00:00Z".parse().unwrap();
    let day = history::saved(&computer.home(), from, from + TimeDelta::days(1));
    assert_eq!((day.hours.len(), day.minutes.count()), (3, 0));

    computer.watch = Watch::new(half_full);
    computer.run(5, Some(60.0), HeatState::Normal);
    assert!(!left_behind.exists());
    assert_eq!(fs::read_to_string(&hours).unwrap(), saved);
}

#[test]
fn minutes_stay_when_their_hours_cannot_be_saved() {
    let mut computer = Computer::starting("2026-12-24T10:00:00Z");
    let minutes = an_old_day(&computer);
    fs::write(computer.folder.path().join("hours"), "").unwrap();
    computer.run(5, Some(60.0), HeatState::Normal);
    assert!(minutes.exists());
    assert_eq!(computer.log()[0]["operation"], "vitals.cleanup");
}

#[test]
fn a_clock_that_is_not_set_yet_leaves_nothing_behind() {
    let mut computer = Computer::starting("1970-01-01T00:00:00Z");
    computer.run(185, Some(60.0), HeatState::Normal);
    assert_eq!(history::since(&computer.home()), None);
}

#[test]
fn a_setting_changes_how_long_minutes_are_kept_and_a_broken_one_deletes_nothing() {
    for (setting, left) in [
        (r#"{"keepMinutesDays": 2}"#, vec!["2026-12-22"]),
        (
            r#"{"keepMinutesDays": "two"}"#,
            vec!["2026-12-21", "2026-12-22"],
        ),
    ] {
        let mut computer = Computer::starting("2026-12-24T10:00:00Z");
        let folder = computer.folder.path();
        fs::write(folder.join("settings.json"), setting).unwrap();
        fs::create_dir(folder.join("history")).unwrap();
        for day in ["2026-12-21", "2026-12-22"] {
            fs::write(folder.join(format!("history/{day}.jsonl")), "").unwrap();
        }
        computer.run(5, Some(60.0), HeatState::Normal);
        let days: Vec<String> = computer
            .home()
            .day_files("history")
            .iter()
            .map(|(day, _)| day.to_string())
            .collect();
        assert_eq!(days, left);
        assert_eq!(computer.log().len(), left.len() - 1);
    }
}

#[test]
fn a_history_that_cannot_be_saved_is_logged_once_and_when_it_works_again() {
    let mut computer = Computer::starting("2026-12-24T10:00:00Z");
    let in_the_way = computer.folder.path().join("history");
    fs::write(&in_the_way, "").unwrap();
    computer.run(185, Some(60.0), HeatState::Normal);
    fs::remove_file(&in_the_way).unwrap();
    computer.run(120, Some(60.0), HeatState::Normal);
    let log = computer.log();
    assert_eq!(log.len(), 2, "{log:?}");
    assert_eq!(log[0]["operation"], "vitals.history");
    assert_eq!(log[0]["level"], "error");
    assert!(log[0]["code"].as_str().unwrap().starts_with("IO_"));
    assert_eq!(log[1]["action"], "back");
}

#[test]
fn a_full_day_of_log_still_takes_failures() {
    let folder = tempfile::tempdir().unwrap();
    let home = Home::at(folder.path());
    log::Line::info("vitals.first").write(&home);
    let (_, file) = home.day_files(log::FOLDER).remove(0);
    let size = |bytes: u64| {
        let file = fs::OpenOptions::new().write(true).open(&file).unwrap();
        file.set_len(bytes).unwrap();
    };
    let length = || fs::metadata(&file).unwrap().len();

    size(2_000_000);
    log::Line::info("vitals.more").write(&home);
    assert_eq!(length(), 2_000_000);
    log::Line::warn("vitals.failure").write(&home);
    assert!(length() > 2_000_000);

    size(4_000_000);
    log::Line::warn("vitals.failure").write(&home);
    assert_eq!(length(), 4_000_000);
}

#[test]
fn a_line_cut_by_a_power_loss_does_not_take_the_next_one_with_it() {
    let mut computer = Computer::starting("2026-12-24T10:00:00Z");
    computer.run(65, Some(60.0), HeatState::Normal);
    let file = computer.folder.path().join("history/2026-12-24.jsonl");
    let whole = fs::read_to_string(&file).unwrap();
    fs::write(&file, format!("{whole}{}", &whole[..40])).unwrap();
    computer.run(60, Some(60.0), HeatState::Normal);
    assert_eq!(clock(&computer.minutes()), ["10:00:00", "10:01:00"]);
}

#[test]
fn invalid_utf8_in_a_cut_line_does_not_hide_other_minutes() {
    let mut computer = Computer::starting("2026-12-24T10:00:00Z");
    computer.run(65, Some(60.0), HeatState::Normal);
    let file = computer.folder.path().join("history/2026-12-24.jsonl");
    let mut bytes = fs::read(&file).unwrap();
    bytes.extend_from_slice(&[0xc3]);
    fs::write(&file, bytes).unwrap();
    computer.run(60, Some(60.0), HeatState::Normal);
    assert_eq!(clock(&computer.minutes()), ["10:00:00", "10:01:00"]);
}
