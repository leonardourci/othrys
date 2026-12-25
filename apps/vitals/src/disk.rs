use crate::{
    home::{remove, Home},
    reading::Space,
};
use chrono::{DateTime, DurationRound, TimeDelta, Utc};
use std::{fs, io};

const FILE: &str = "disk-nearly-full-since";
const NEARLY_FULL: f64 = 0.85;
/// A little more room, so that a disk around the limit does not warn again and again.
const ROOM_AGAIN: f64 = 0.83;

/// What is saved goes on until there is room again, also over a restart.
pub fn nearly_full_since(home: &Home, now: DateTime<Utc>, disk: Space) -> Option<DateTime<Utc>> {
    let saved = saved(home);
    let limit = if saved.is_some() {
        ROOM_AGAIN
    } else {
        NEARLY_FULL
    };
    let share_used = disk.used_bytes as f64 / disk.total_bytes.max(1) as f64;
    let this_minute = now.duration_trunc(TimeDelta::minutes(1)).unwrap_or(now);
    (share_used >= limit).then_some(saved.unwrap_or(this_minute))
}

pub fn saved(home: &Home) -> Option<DateTime<Utc>> {
    let text = fs::read_to_string(home.path(FILE)).ok()?;
    text.trim().parse().ok()
}

pub fn save(home: &Home, since: Option<DateTime<Utc>>) -> io::Result<()> {
    match since {
        Some(since) => home.replace(FILE, &format!("{}\n", since.to_rfc3339())),
        None => remove(&home.path(FILE)),
    }
}
