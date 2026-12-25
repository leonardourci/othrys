use chrono::{DateTime, TimeDelta, Utc};
use othrys_vitals::{
    history::{CoresUsed, Minute},
    points::{self, Heat, Hot, Hottest, Points},
    reading::{self, Space},
    sample::HeatState,
};

const GIGABYTE: u64 = 1024 * 1024 * 1024;

fn time(text: &str) -> DateTime<Utc> {
    format!("2026-12-24T{text}Z").parse().unwrap()
}

fn minute(at: &str, in_use: f64, celsius: f64, state: HeatState) -> Minute {
    Minute {
        at: time(at),
        cores: CoresUsed { total: 8, in_use },
        heat: reading::Heat {
            celsius: Some(celsius),
            limit_celsius: None,
            state: Some(state),
        },
        memory: Some(Space {
            total_bytes: 32 * GIGABYTE,
            used_bytes: in_use as u64 * GIGABYTE,
        }),
        disk: None,
        battery: None,
        busiest: None,
    }
}

fn hour(most: u32, minutes: Vec<Minute>) -> Points {
    points::of(
        minutes.into_iter(),
        time("15:00:00"),
        time("16:00:00"),
        most,
    )
}

fn clock(points: &Points) -> Vec<String> {
    let at = |point: &points::Point| point.at.format("%H:%M").to_string();
    points.points.iter().map(at).collect()
}

#[test]
fn a_point_carries_the_average_and_the_most_of_its_minutes() {
    let answer = hour(
        4,
        vec![
            minute("15:01:00", 2.0, 60.0, HeatState::Normal),
            minute("15:02:00", 8.0, 96.0, HeatState::Hot),
            minute("15:09:00", 5.0, 81.0, HeatState::Normal),
        ],
    );
    assert_eq!(clock(&answer), ["15:00"]);
    let point = &answer.points[0];
    assert_eq!(point.minutes, 3);
    assert_eq!((point.cores.in_use, point.cores.most), (5.0, 8.0));
    assert_eq!(point.cores.total, 8);
    let heat = Heat {
        celsius: Some(79.0),
        most_celsius: Some(96.0),
        hot_minutes: Some(1),
    };
    assert_eq!(point.heat, heat);
    let memory = point.memory.unwrap();
    assert_eq!(memory.used_bytes, 5 * GIGABYTE);
    assert_eq!(memory.total_bytes, 32 * GIGABYTE);
}

#[test]
fn points_lie_on_an_even_grid_and_a_pause_has_none() {
    let normal = |at| minute(at, 1.0, 50.0, HeatState::Normal);
    let answer = hour(
        4,
        vec![normal("15:14:00"), normal("15:15:00"), normal("15:50:00")],
    );
    assert_eq!(clock(&answer), ["15:00", "15:15", "15:45"]);
    let every_minute = hour(500, vec![normal("15:14:00"), normal("15:15:00")]);
    assert_eq!(clock(&every_minute), ["15:14", "15:15"]);
}

#[test]
fn a_span_that_begins_within_a_minute_never_gets_too_many_points() {
    let from = time("15:00:30");
    let minutes = (1..=60).map(|offset| Minute {
        at: time("15:00:00") + TimeDelta::minutes(offset),
        ..minute("15:00:00", 1.0, 50.0, HeatState::Normal)
    });
    let answer = points::of(minutes, from, from + TimeDelta::hours(1), 30);
    assert!(answer.points.len() <= 30, "{}", answer.points.len());
    let watched: usize = answer.points.iter().map(|point| point.minutes).sum();
    assert_eq!(watched, 60);
}

#[test]
fn the_facts_count_minutes_and_not_points() {
    let answer = hour(
        1,
        vec![
            minute("15:01:00", 8.0, 90.0, HeatState::Normal),
            minute("15:02:00", 8.0, 97.5, HeatState::Hot),
            minute("15:03:00", 8.0, 98.0, HeatState::Hot),
            minute("15:04:00", 8.0, 80.0, HeatState::Warm),
            minute("15:05:00", 8.0, 98.0, HeatState::Hot),
            minute("15:20:00", 8.0, 91.0, HeatState::Hot),
        ],
    );
    assert_eq!(answer.points.len(), 1);
    let hottest = Hottest {
        at: time("15:03:00"),
        celsius: 98.0,
    };
    assert_eq!(answer.hottest, Some(hottest));
    let hot = Hot {
        times: 3,
        minutes: 4,
        first: Some(time("15:02:00")),
    };
    assert_eq!(answer.hot, hot);
}

#[test]
fn a_computer_without_degrees_or_a_word_says_neither() {
    let mut silent = minute("15:01:00", 1.0, 0.0, HeatState::Normal);
    silent.heat.celsius = None;
    silent.heat.state = None;
    silent.memory = None;
    let answer = hour(4, vec![silent]);
    let heat = Heat {
        celsius: None,
        most_celsius: None,
        hot_minutes: None,
    };
    assert_eq!(answer.points[0].heat, heat);
    assert_eq!(answer.points[0].memory, None);
    assert_eq!((answer.hottest, answer.hot), (None, Hot::default()));
}
