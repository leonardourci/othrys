use crate::{
    busiest::Program,
    home::Home,
    reading::{Heat, Space},
    sample::{Battery, HeatState},
};
use chrono::{DateTime, TimeDelta, Utc};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, OpenOptions},
    io::{self, Read, Seek, SeekFrom, Write},
    path::Path,
};

pub const FOLDER: &str = "history";
/// The running minute is not saved yet.
const UNSAVED: TimeDelta = TimeDelta::minutes(2);

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Minute {
    pub at: DateTime<Utc>,
    pub cores: CoresUsed,
    pub heat: Heat,
    pub memory: Option<Space>,
    pub disk: Option<Space>,
    pub battery: Option<Battery>,
    #[serde(default)]
    pub busiest: Option<Vec<Program>>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoresUsed {
    pub total: usize,
    pub in_use: f64,
}

pub fn append(home: &Home, minute: &Minute) -> io::Result<()> {
    home.create_private(FOLDER)?;
    let mut file = OpenOptions::new()
        .create(true)
        .read(true)
        .append(true)
        .open(home.day_file(FOLDER, minute.at.date_naive()))?;
    let line = serde_json::to_string(minute)?;
    let start = if ends_in_the_middle(&mut file)? {
        "\n"
    } else {
        ""
    };
    file.write_all(format!("{start}{line}\n").as_bytes())
}

/// Opens each day only when its turn comes, so a long span never sits in memory.
pub fn between(
    home: &Home,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
) -> impl Iterator<Item = Minute> {
    home.day_files(FOLDER)
        .into_iter()
        .filter(move |(day, _)| (from.date_naive()..=to.date_naive()).contains(day))
        .flat_map(|(_, file)| minutes_in(&file))
        .filter(move |minute| minute.at >= from && minute.at < to)
}

pub fn since(home: &Home) -> Option<DateTime<Utc>> {
    home.day_files(FOLDER)
        .into_iter()
        .find_map(|(_, file)| Some(minutes_in(&file).first()?.at))
}

fn minutes_in(file: &Path) -> Vec<Minute> {
    let bytes = fs::read(file).unwrap_or_default();
    String::from_utf8_lossy(&bytes)
        .lines()
        .filter_map(|line| serde_json::from_str(line).ok())
        .collect()
}

pub fn hot_since(home: &Home, now: DateTime<Utc>) -> DateTime<Utc> {
    let mut since = now;
    let mut allowance = UNSAVED;
    let days = home.day_files(FOLDER).into_iter().rev();
    let minutes = days.flat_map(|(_, file)| minutes_in(&file).into_iter().rev());
    for minute in minutes.filter(|minute| minute.at < now) {
        let adjoins = since - minute.at <= allowance;
        if !adjoins || minute.heat.state != Some(HeatState::Hot) {
            break;
        }
        since = minute.at;
        allowance = TimeDelta::minutes(1);
    }
    since
}

/// A computer that lost power can leave half a line behind.
fn ends_in_the_middle(file: &mut fs::File) -> io::Result<bool> {
    if file.metadata()?.len() == 0 {
        return Ok(false);
    }
    let mut last = [0];
    file.seek(SeekFrom::End(-1))?;
    file.read_exact(&mut last)?;
    Ok(last != *b"\n")
}
