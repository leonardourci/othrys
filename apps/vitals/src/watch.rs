use crate::{
    busiest, disk,
    history::{self, CoresUsed, Minute},
    home::{remove, Home},
    log::{self, Line},
    processes::Processes,
    reading::{self, Reading, Space, Unit},
    sample::{HeatState, Sample},
    settings::Settings,
};
use chrono::{DateTime, Datelike, DurationRound, NaiveDate, TimeDelta, Utc};
use std::{io, time::Duration};

pub const EVERY: TimeDelta = TimeDelta::seconds(5);
const MINUTE: TimeDelta = TimeDelta::minutes(1);
/// Longer without a sample means that the computer slept or its clock was set.
const GAP: TimeDelta = TimeDelta::seconds(20);
const EARLIEST_YEAR_OF_A_SET_CLOCK: i32 = 2026;
const LONGEST_COMPARED: Duration = Duration::from_secs(80);

pub struct Watch {
    disk: fn() -> Option<Space>,
    samples: Vec<Sample>,
    processes: Option<(DateTime<Utc>, Processes)>,
    cleaned: Option<NaiveDate>,
    hot_minutes: u32,
    lost: Vec<&'static str>,
}

impl Watch {
    pub fn new(disk: fn() -> Option<Space>) -> Self {
        Self {
            disk,
            samples: Vec::new(),
            processes: None,
            cleaned: None,
            hot_minutes: 0,
            lost: Vec::new(),
        }
    }

    /// Nothing until two samples follow a gap: core use needs two, and older ones are over.
    pub fn now(&self, at: DateTime<Utc>, home: &Home) -> Option<Reading> {
        let last = self.samples.last()?;
        if at - last.at > GAP {
            return None;
        }
        let recent = self
            .samples
            .partition_point(|sample| sample.at < last.at - MINUTE);
        let minute = &self.samples[recent..];
        (minute.len() > 1).then(|| Reading::of(minute, home))
    }

    pub fn cores(&self) -> Option<CoresUsed> {
        let latest = &self.samples[self.samples.len().checked_sub(2)?..];
        let cores = reading::cores(latest, Unit::Cores);
        (cores.total > 0).then_some(CoresUsed {
            total: cores.total,
            in_use: cores.in_use,
        })
    }

    pub fn add(&mut self, sample: Sample, home: &Home) {
        self.tidy_older_days(sample.at.date_naive(), home);
        let last = self.samples.last().map(|last| last.at);
        if last.is_some_and(|last| !(TimeDelta::zero()..=GAP).contains(&(sample.at - last))) {
            self.samples.clear();
            self.processes = None;
            self.hot_minutes = 0;
        }
        self.notice_sensors(&sample, home);
        let running = self.samples.last().map(|last| minute_of(last.at));
        let minute = minute_of(sample.at);
        let oldest = sample.at - MINUTE - GAP;
        self.samples.push(sample);
        if let Some(finished) = running.filter(|running| *running < minute) {
            self.finish(finished, home);
        }
        self.samples.retain(|sample| sample.at >= oldest);
    }

    fn finish(&mut self, at: DateTime<Utc>, home: &Home) {
        let watched: Vec<Sample> = self
            .samples
            .iter()
            .filter(|sample| minute_of(sample.at) == at)
            .cloned()
            .collect();
        let [first, .., last] = &watched[..] else {
            return;
        };
        let missed_its_start = first.at > at && self.samples[0].at >= at;
        if missed_its_start || at.year() < EARLIEST_YEAR_OF_A_SET_CLOCK {
            return;
        }
        let cores = reading::cores(&watched, Unit::Cores);
        let minute = Minute {
            at,
            cores: CoresUsed {
                total: cores.total,
                in_use: cores.in_use,
            },
            heat: reading::heat(&watched),
            memory: reading::memory(),
            disk: (self.disk)(),
            battery: last.battery,
            busiest: self.busiest_since_the_last_look(home),
        };
        self.notice_heat(&minute, home);
        self.notice_disk(at, minute.disk, home);
        self.notice("vitals.history", history::append(home, &minute), home);
    }

    fn busiest_since_the_last_look(&mut self, home: &Home) -> Option<Vec<busiest::Program>> {
        if !Settings::read(home).unwrap_or_default().busiest_programs {
            self.processes = None;
            return None;
        }
        let now = (self.samples.last()?.at, Processes::now());
        let (at, before) = self.processes.replace(now)?;
        let (now, after) = self.processes.as_ref()?;
        let passed = (*now - at).to_std().ok()?;
        (passed <= LONGEST_COMPARED).then(|| busiest::between(&before, after, passed))
    }

    fn tidy_older_days(&mut self, today: NaiveDate, home: &Home) {
        if self.cleaned == Some(today) {
            return;
        }
        self.cleaned = Some(today);
        let cleaned = Settings::read(home)
            .and_then(|settings| {
                history::turn_older_days_into_hours(home, today, settings.keep_minutes_days)
            })
            .and_then(|()| {
                let logs = home.older_days(log::FOLDER, today, log::KEEP_DAYS)?;
                logs.iter().try_for_each(|(_, file)| remove(file))
            });
        self.notice("vitals.cleanup", cleaned, home);
    }

    fn notice_heat(&mut self, minute: &Minute, home: &Home) {
        if minute.heat.state == Some(HeatState::Hot) {
            if self.hot_minutes == 0 {
                Line::warn("vitals.hot").write(home);
            }
            self.hot_minutes += 1;
        } else if self.hot_minutes > 0 {
            let hot = Duration::from_secs(60) * self.hot_minutes;
            Line::info("vitals.cool").ms(hot).write(home);
            self.hot_minutes = 0;
        }
    }

    pub fn notice_disk(&mut self, at: DateTime<Utc>, space: Option<Space>, home: &Home) {
        let Some(space) = space else {
            return;
        };
        let before = disk::saved(home);
        let since = disk::nearly_full_since(home, at, space);
        if before == since {
            return;
        }
        let saved = disk::save(home, since);
        if saved.is_ok() {
            match since {
                Some(_) => Line::warn("vitals.disk").action("nearly-full"),
                None => Line::info("vitals.disk").action("room"),
            }
            .write(home);
        }
        self.notice("vitals.disk", saved, home);
    }

    fn notice_sensors(&mut self, sample: &Sample, home: &Home) {
        let Some(last) = self.samples.last() else {
            return;
        };
        let answered = |sample: &Sample| {
            [
                ("cores", !sample.cores.is_empty()),
                ("degrees", sample.heat.celsius.is_some()),
                ("heat", sample.heat.signal.is_some()),
            ]
        };
        for ((name, before), (_, now)) in answered(last).into_iter().zip(answered(sample)) {
            if before && !now && self.newly_lost(name) {
                Line::warn("vitals.sensor")
                    .name(name)
                    .action("lost")
                    .write(home);
            }
            if now && self.is_back(name) {
                Line::info("vitals.sensor")
                    .name(name)
                    .action("back")
                    .write(home);
            }
        }
    }

    fn notice(&mut self, operation: &'static str, outcome: io::Result<()>, home: &Home) {
        match outcome {
            Err(error) if self.newly_lost(operation) => Line::error(operation, &error).write(home),
            Ok(()) if self.is_back(operation) => Line::info(operation).action("back").write(home),
            _ => {}
        }
    }

    fn newly_lost(&mut self, name: &'static str) -> bool {
        let new = !self.lost.contains(&name);
        if new {
            self.lost.push(name);
        }
        new
    }

    fn is_back(&mut self, name: &'static str) -> bool {
        let before = self.lost.len();
        self.lost.retain(|lost| *lost != name);
        self.lost.len() < before
    }
}

fn minute_of(at: DateTime<Utc>) -> DateTime<Utc> {
    at.duration_trunc(MINUTE).unwrap_or(at)
}
