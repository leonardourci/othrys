use chrono::{DateTime, TimeDelta, Utc};
use othrys_vitals::{
    disk::nearly_full_since,
    home::Home,
    log,
    reading::{Cores, DiskNow, Heat, HeatNow, Reading, Space, Unit},
    watch::Watch,
};
use serde_json::{json, Value};

fn disk(percent: u64) -> Space {
    Space {
        total_bytes: 1_000,
        used_bytes: percent * 10,
    }
}

fn time(text: &str) -> DateTime<Utc> {
    format!("2026-12-24T{text}Z").parse().unwrap()
}

#[test]
fn a_nearly_full_disk_warns_once_until_there_is_room_again() {
    let folder = tempfile::tempdir().unwrap();
    let home = Home::at(folder.path());
    let mut watch = Watch::new(|| None);
    let used = [84, 85, 84, 86, 83, 82, 84, 85];
    for (minute, percent) in (0..).zip(used) {
        let at = time("10:00:00") + TimeDelta::minutes(minute);
        watch.notice_disk(at, Some(disk(percent)), &home);
    }
    let actions: Vec<String> = log::saved(&home)
        .lines()
        .map(|line| serde_json::from_str::<Value>(line).unwrap())
        .map(|line| format!("{} {}", line["level"], line["action"]))
        .collect();
    let warning = r#""warn" "nearly-full""#;
    assert_eq!(actions, [warning, r#""info" "room""#, warning]);
}

#[test]
fn the_answer_always_carries_since_when() {
    let folder = tempfile::tempdir().unwrap();
    let home = Home::at(folder.path());
    let answer = |percent| json!(DiskNow::of(&home, time("08:00:40"), disk(percent)));
    let room = json!({ "totalBytes": 1000, "usedBytes": 840, "nearlyFullSince": null });
    assert_eq!(answer(84), room);
    assert_eq!(answer(85)["nearlyFullSince"], "2026-12-24T08:00:00Z");
}

#[test]
fn the_command_says_nearly_full_on_its_disk_line() {
    let folder = tempfile::tempdir().unwrap();
    let home = Home::at(folder.path());
    let printed = |used_gigabytes: u64| {
        let space = Space {
            total_bytes: 1_000_000_000_000,
            used_bytes: used_gigabytes * 1_000_000_000,
        };
        let reading = Reading {
            version: "0.0.0",
            at: time("08:00:40"),
            name: None,
            computer: None,
            system: None,
            cores: Cores {
                total: 0,
                in_use: 0.0,
                unit: Unit::Cores,
                each: Vec::new(),
            },
            heat: HeatNow {
                heat: Heat {
                    celsius: None,
                    limit_celsius: None,
                    state: None,
                },
                hot_since: None,
            },
            memory: None,
            disk: Some(DiskNow::of(&home, time("08:00:40"), space)),
            battery: None,
            own_use: None,
        };
        reading.to_string()
    };
    assert!(printed(840).contains("Disk     840 of 1000 GB in use\n"));
    assert!(printed(900).contains("Disk     900 of 1000 GB in use, nearly full\n"));
}

#[test]
fn a_restart_neither_warns_again_nor_begins_the_time_again() {
    let folder = tempfile::tempdir().unwrap();
    let home = Home::at(folder.path());
    let since = |at, percent| nearly_full_since(&home, time(at), disk(percent));
    assert_eq!(since("08:00:40", 84), None);
    assert_eq!(since("08:00:40", 85), Some(time("08:00:00")));

    for at in ["08:00:00", "23:00:00"] {
        Watch::new(|| None).notice_disk(time(at), Some(disk(90)), &home);
    }
    assert_eq!(since("23:30:00", 84), Some(time("08:00:00")));
    assert_eq!(since("23:30:00", 82), None);
    assert_eq!(log::saved(&home).lines().count(), 1);
}
