use crate::{
    busiest::Program,
    home::{remove, Home},
    points::{merged, Point},
    reading::{Heat, Space},
    sample::{Battery, HeatState},
};
use chrono::{DateTime, DurationRound, NaiveDate, TimeDelta, Utc};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::json;
use std::{
    collections::HashSet,
    fs::{self, OpenOptions},
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};

const MINUTES: &str = "history";
const HOURS: &str = "hours";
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

/// What is known of a span: hours of the older days, minutes of the newer ones.
pub struct Saved<Minutes> {
    pub hours: Vec<Point>,
    pub minutes: Minutes,
}

pub fn append(home: &Home, minute: &Minute) -> io::Result<()> {
    home.create_private(MINUTES)?;
    let mut file = OpenOptions::new()
        .create(true)
        .read(true)
        .append(true)
        .open(home.day_file(MINUTES, minute.at.date_naive()))?;
    let line = serde_json::to_string(minute)?;
    let start = if ends_in_the_middle(&mut file)? {
        "\n"
    } else {
        ""
    };
    file.write_all(format!("{start}{line}\n").as_bytes())
}

pub fn minutes(
    home: &Home,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
) -> impl Iterator<Item = Minute> {
    days_in(home, MINUTES, from, to)
        .into_iter()
        .flat_map(|(_, file)| lines_in::<Minute>(&file))
        .filter(move |minute| minute.at >= from && minute.at < to)
}

pub fn saved(
    home: &Home,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
) -> Saved<impl Iterator<Item = Minute>> {
    let days = days_in(home, HOURS, from, to);
    let hours = days
        .iter()
        .flat_map(|(_, file)| lines_in::<Point>(file))
        .filter(|hour| hour.at >= from && hour.at < to)
        .collect();
    let thinned: HashSet<NaiveDate> = days.into_iter().map(|(day, _)| day).collect();
    let is_thinned = move |minute: &Minute| thinned.contains(&minute.at.date_naive());
    Saved {
        hours,
        minutes: minutes(home, from, to).filter(move |minute| !is_thinned(minute)),
    }
}

fn days_in(
    home: &Home,
    folder: &str,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
) -> Vec<(NaiveDate, PathBuf)> {
    let mut days = home.day_files(folder);
    days.retain(|(day, _)| (from.date_naive()..=to.date_naive()).contains(day));
    days
}

pub fn since(home: &Home) -> Option<DateTime<Utc>> {
    let first_hour = home
        .day_files(HOURS)
        .into_iter()
        .find_map(|(_, file)| Some(lines_in::<Point>(&file).first()?.at));
    first_hour.or_else(|| {
        home.day_files(MINUTES)
            .into_iter()
            .find_map(|(_, file)| Some(lines_in::<Minute>(&file).first()?.at))
    })
}

/// The minutes of each day before the newest `keep` go on as one line for each hour.
pub fn thin_out(home: &Home, today: NaiveDate, keep: u32) -> io::Result<()> {
    for (day, file) in home.older_days(MINUTES, today, keep)? {
        let hours = home.day_file(HOURS, day);
        if !hours.exists() {
            let minutes: Vec<Point> = lines_of::<Minute>(&fs::read(&file)?)
                .iter()
                .map(Point::from)
                .collect();
            let hour_of = |point: &Point| point.at.duration_trunc(TimeDelta::hours(1));
            let text: String = minutes
                .chunk_by(|one, other| hour_of(one) == hour_of(other))
                .filter_map(|minutes| merged(hour_of(&minutes[0]).ok()?, minutes))
                .map(|hour| format!("{}\n", json!(hour)))
                .collect();
            home.create_private(HOURS)?;
            home.replace(&format!("{HOURS}/{day}.jsonl"), &text)?;
            // The minutes go next, so the hours must be on the disk and not only on their way.
            OpenOptions::new().append(true).open(&hours)?.sync_all()?;
        }
        remove(&file)?;
    }
    Ok(())
}

fn lines_in<Line: DeserializeOwned>(file: &Path) -> Vec<Line> {
    lines_of(&fs::read(file).unwrap_or_default())
}

fn lines_of<Line: DeserializeOwned>(bytes: &[u8]) -> Vec<Line> {
    String::from_utf8_lossy(bytes)
        .lines()
        .filter_map(|line| serde_json::from_str(line).ok())
        .collect()
}

pub fn hot_since(home: &Home, now: DateTime<Utc>) -> DateTime<Utc> {
    let mut since = now;
    let mut allowance = UNSAVED;
    let days = home.day_files(MINUTES).into_iter().rev();
    let minutes = days.flat_map(|(_, file)| lines_in::<Minute>(&file).into_iter().rev());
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
