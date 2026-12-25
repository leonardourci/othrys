use crate::{history::Minute, points::average_and_most, runs::Run, sample::HeatState};
use chrono::{DateTime, Local, TimeDelta, Utc};
use std::fmt::Write;

const ROW_MINUTES: [i64; 5] = [1, 5, 15, 60, 1440];
const MOST_ROWS: i64 = 48;
const GIGABYTE: f64 = (1024_u64 * 1024 * 1024) as f64;

pub fn of(name: &str, minutes: &[Minute], from: DateTime<Utc>, to: DateTime<Utc>) -> String {
    let mut text = format!("{name}, {} to {}\n", local(from), local(to));
    if minutes.is_empty() {
        text += "Nothing was read in this time. `othrys-vitals serve` keeps the history while it runs.\n";
        return text;
    }
    let row = row_length(to - from);
    text += "Time          Cores in use     Heat               Memory\n";
    let mut expected = None;
    for rows in minutes.chunk_by(|one, other| row_of(one.at, row) == row_of(other.at, row)) {
        let at = row_of(rows[0].at, row);
        if expected.is_some_and(|expected| at > expected) {
            text += "              nothing read: asleep or off\n";
        }
        expected = Some(at + row);
        let _ = write!(text, "{}  {}", local(at), summary(rows));
        if (rows.len() as i64) < row.num_minutes() {
            let _ = write!(text, ", {} min watched", rows.len());
        }
        text += "\n";
    }
    text + &heat_summary(minutes)
}

fn row_length(span: TimeDelta) -> TimeDelta {
    let minutes = ROW_MINUTES
        .into_iter()
        .find(|row| span.num_minutes() <= row * MOST_ROWS)
        .unwrap_or(ROW_MINUTES[ROW_MINUTES.len() - 1]);
    TimeDelta::minutes(minutes)
}

fn row_of(at: DateTime<Utc>, row: TimeDelta) -> DateTime<Utc> {
    let offset = i64::from(at.with_timezone(&Local).offset().local_minus_utc());
    let local = at.timestamp() + offset;
    at - TimeDelta::seconds(local.rem_euclid(row.num_seconds()))
}

fn summary(minutes: &[Minute]) -> String {
    let cores = minutes.iter().map(|minute| minute.cores.in_use);
    let degrees = minutes.iter().filter_map(|minute| minute.heat.celsius);
    let memory = minutes.iter().filter_map(|minute| minute.memory);
    let cores = average_and_most(cores).map_or(String::new(), |(average, most)| {
        format!("{average:.1} (most {most:.0})")
    });
    let degrees = average_and_most(degrees)
        .map_or("not available".to_owned(), |(average, most)| {
            format!("{average:.0} °C (most {most:.0})")
        });
    let memory = average_and_most(memory.map(|memory| memory.used_bytes as f64 / GIGABYTE))
        .map_or(String::new(), |(average, _)| format!("{average:.0} GB"));
    format!("{cores:<15}  {degrees:<17}  {memory}")
}

fn heat_summary(minutes: &[Minute]) -> String {
    if minutes.iter().all(|minute| minute.heat.state.is_none()) {
        return "This computer does not say when it is hot.\n".to_owned();
    }
    let hot: Vec<&Minute> = minutes
        .iter()
        .filter(|minute| minute.heat.state == Some(HeatState::Hot))
        .collect();
    match hot.last() {
        Some(last) => format!(
            "Hot for {} minutes, last at {}\n",
            hot.len(),
            local(last.at)
        ),
        None => "Never hot\n".to_owned(),
    }
}

fn local(at: DateTime<Utc>) -> String {
    at.with_timezone(&Local).format("%b %d %H:%M").to_string()
}

pub fn of_runs(runs: &[Run], now: DateTime<Utc>) -> String {
    if runs.is_empty() {
        return "Nothing is known to have run in this time.\n".to_owned();
    }
    let mut text =
        "Started       Took              Cores           Memory                  Name\n".to_owned();
    for run in runs {
        let took = match run.end {
            Some(end) => length(end - run.start),
            None => format!("{} so far", length(now - run.start)),
        };
        let cores = run.cores.map_or_else(String::new, |cores| {
            format!("{:.1} (most {:.0})", cores.average, cores.most)
        });
        let memory = run.memory.map_or_else(String::new, |memory| {
            let (average, most) = (size(memory.average_bytes), size(memory.most_bytes));
            format!("{average} (most {most})")
        });
        let failed = run.exit_code.filter(|code| *code != 0);
        let failed = failed.map_or_else(String::new, |code| format!(", exit code {code}"));
        let started = local(run.start);
        let _ = writeln!(
            text,
            "{started}  {took:<16}  {cores:<14}  {memory:<22}  {}{failed}",
            run.name
        );
    }
    text
}

fn length(took: TimeDelta) -> String {
    let seconds = took.num_seconds().max(0);
    match seconds {
        ..120 => format!("{seconds} s"),
        120..7200 => format!("{} min", seconds / 60),
        _ => format!("{} h", seconds / 3600),
    }
}

fn size(bytes: u64) -> String {
    let gigabytes = bytes as f64 / GIGABYTE;
    if gigabytes < 1.0 {
        format!("{:.0} MB", gigabytes * 1024.0)
    } else {
        format!("{gigabytes:.1} GB")
    }
}
