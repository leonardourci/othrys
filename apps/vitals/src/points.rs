use crate::{
    history::Minute,
    reading::{rounded, Space},
    sample::HeatState,
};
use chrono::{DateTime, DurationRound, TimeDelta, Utc};
use serde::Serialize;

pub const MOST: u32 = 2_000;

/// A span as at most so many points on an even grid. The facts count every minute.
#[derive(Debug, Default, Serialize)]
pub struct Points {
    pub points: Vec<Point>,
    pub hottest: Option<Hottest>,
    pub hot: Hot,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Point {
    pub at: DateTime<Utc>,
    pub minutes: usize,
    pub cores: Cores,
    pub heat: Heat,
    pub memory: Option<Space>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cores {
    pub total: usize,
    pub in_use: f64,
    pub most: f64,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Heat {
    pub celsius: Option<f64>,
    pub most_celsius: Option<f64>,
    pub hot_minutes: Option<usize>,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Hottest {
    pub at: DateTime<Utc>,
    pub celsius: f64,
}

#[derive(Debug, Default, PartialEq, Serialize)]
pub struct Hot {
    pub times: usize,
    pub minutes: usize,
    pub first: Option<DateTime<Utc>>,
}

pub fn of(
    minutes: impl Iterator<Item = Minute>,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
    most: u32,
) -> Points {
    let start = from.duration_trunc(TimeDelta::minutes(1)).unwrap_or(from);
    let seconds = (to - start).num_seconds().max(1).unsigned_abs();
    let step = 60 * seconds.div_ceil(60 * u64::from(most)) as i64;
    let grid = |at: DateTime<Utc>| {
        let since_start = (at - start).num_seconds();
        start + TimeDelta::seconds(since_start - since_start % step)
    };

    let mut answer = Points::default();
    let mut together: Vec<Minute> = Vec::new();
    let mut last_hot = None;
    for minute_read in minutes {
        answer.count_heat(&minute_read, &mut last_hot);
        let begins_another = together
            .first()
            .is_some_and(|first| grid(first.at) != grid(minute_read.at));
        if begins_another {
            answer.points.push(point(grid(together[0].at), &together));
            together.clear();
        }
        together.push(minute_read);
    }
    if let Some(first) = together.first() {
        answer.points.push(point(grid(first.at), &together));
    }
    answer
}

impl Points {
    fn count_heat(&mut self, minute: &Minute, last_hot: &mut Option<DateTime<Utc>>) {
        let hottest = self.hottest.as_ref().map(|hottest| hottest.celsius);
        if let Some(celsius) = minute.heat.celsius {
            if hottest.is_none_or(|hottest| celsius > hottest) {
                self.hottest = Some(Hottest {
                    at: minute.at,
                    celsius,
                });
            }
        }
        if minute.heat.state != Some(HeatState::Hot) {
            return;
        }
        let goes_on = last_hot.is_some_and(|last| minute.at - last == TimeDelta::minutes(1));
        self.hot.times += usize::from(!goes_on);
        self.hot.minutes += 1;
        self.hot.first.get_or_insert(minute.at);
        *last_hot = Some(minute.at);
    }
}

fn point(at: DateTime<Utc>, minutes: &[Minute]) -> Point {
    let cores = minutes.iter().map(|minute| minute.cores.in_use);
    let degrees = minutes.iter().filter_map(|minute| minute.heat.celsius);
    let mut memory = minutes.iter().filter_map(|minute| minute.memory);
    let states = minutes.iter().filter_map(|minute| minute.heat.state);
    let hot = states.clone().filter(|state| *state == HeatState::Hot);
    let (in_use, most) = average_and_most(cores).unwrap_or_default();
    let degrees = average_and_most(degrees);
    let used = average_and_most(memory.clone().map(|memory| memory.used_bytes as f64));
    Point {
        at,
        minutes: minutes.len(),
        cores: Cores {
            total: minutes
                .iter()
                .map(|minute| minute.cores.total)
                .max()
                .unwrap_or(0),
            in_use: rounded(in_use, 1),
            most,
        },
        heat: Heat {
            celsius: degrees.map(|(average, _)| rounded(average, 1)),
            most_celsius: degrees.map(|(_, most)| most),
            hot_minutes: states.clone().next().map(|_| hot.count()),
        },
        memory: used.zip(memory.next_back()).map(|((used, _), last)| Space {
            total_bytes: last.total_bytes,
            used_bytes: used as u64,
        }),
    }
}

pub fn average_and_most(values: impl Iterator<Item = f64>) -> Option<(f64, f64)> {
    let values: Vec<f64> = values.collect();
    let most = values.iter().copied().max_by(f64::total_cmp)?;
    Some((values.iter().sum::<f64>() / values.len() as f64, most))
}
