use crate::{
    history::{Minute, Saved},
    reading::{rounded, Space},
    sample::HeatState,
};
use chrono::{DateTime, DurationRound, TimeDelta, Utc};
use serde::{Deserialize, Serialize};

pub const MOST: u32 = 2_000;

#[derive(Debug, Default, Serialize)]
pub struct Points {
    pub points: Vec<Point>,
    pub hottest: Option<Hottest>,
    pub hot: Hot,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Point {
    pub at: DateTime<Utc>,
    pub minutes: usize,
    pub cores: Cores,
    pub heat: Heat,
    pub memory: Option<Space>,
    pub disk: Option<Space>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cores {
    pub total: usize,
    pub in_use: f64,
    pub most: f64,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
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
    saved: Saved<impl Iterator<Item = Minute>>,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
    most: u32,
) -> Points {
    let smallest = if saved.hours.is_empty() {
        TimeDelta::minutes(1)
    } else {
        TimeDelta::hours(1)
    };
    let start = from.duration_trunc(smallest).unwrap_or(from);
    let seconds = (to - start).num_seconds().max(1).unsigned_abs();
    let smallest = smallest.num_seconds();
    let step = smallest * seconds.div_ceil(smallest.unsigned_abs() * u64::from(most)) as i64;
    let grid = |at: DateTime<Utc>| {
        let since_start = (at - start).num_seconds();
        start + TimeDelta::seconds(since_start - since_start % step)
    };

    let mut answer = Points::default();
    let mut together: Vec<Point> = Vec::new();
    let mut hot_until = None;
    let hours = saved
        .hours
        .into_iter()
        .map(|hour| (hour, TimeDelta::hours(1)));
    let minutes = saved
        .minutes
        .map(|minute| (Point::from(&minute), TimeDelta::minutes(1)));
    for (point, length) in hours.chain(minutes) {
        answer.count_heat(&point, length, &mut hot_until);
        let begins_another = together
            .first()
            .is_some_and(|first| grid(first.at) != grid(point.at));
        if begins_another {
            answer
                .points
                .extend(merged(grid(together[0].at), &together));
            together.clear();
        }
        together.push(point);
    }
    if let Some(first) = together.first() {
        answer.points.extend(merged(grid(first.at), &together));
    }
    answer
}

impl Points {
    fn count_heat(
        &mut self,
        point: &Point,
        length: TimeDelta,
        hot_until: &mut Option<DateTime<Utc>>,
    ) {
        let hottest = self.hottest.as_ref().map(|hottest| hottest.celsius);
        if let Some(celsius) = point.heat.most_celsius {
            if hottest.is_none_or(|hottest| celsius > hottest) {
                self.hottest = Some(Hottest {
                    at: point.at,
                    celsius,
                });
            }
        }
        let Some(minutes @ 1..) = point.heat.hot_minutes else {
            return;
        };
        self.hot.times += usize::from(*hot_until != Some(point.at));
        self.hot.minutes += minutes;
        self.hot.first.get_or_insert(point.at);
        *hot_until = Some(point.at + length);
    }
}

impl From<&Minute> for Point {
    fn from(minute: &Minute) -> Self {
        let is_hot = |state| usize::from(state == HeatState::Hot);
        Self {
            at: minute.at,
            minutes: 1,
            cores: Cores {
                total: minute.cores.total,
                in_use: minute.cores.in_use,
                most: minute.cores.in_use,
            },
            heat: Heat {
                celsius: minute.heat.celsius,
                most_celsius: minute.heat.celsius,
                hot_minutes: minute.heat.state.map(is_hot),
            },
            memory: minute.memory,
            disk: minute.disk,
        }
    }
}

pub fn merged(at: DateTime<Utc>, points: &[Point]) -> Option<Point> {
    let average = |value: fn(&Point) -> Option<f64>| {
        let known = points
            .iter()
            .filter_map(|point| Some((value(point)?, point.minutes as f64)));
        let (sum, minutes) = known.fold((0.0, 0.0), |(sum, all), (value, minutes)| {
            (sum + value * minutes, all + minutes)
        });
        (minutes > 0.0).then(|| sum / minutes)
    };
    let last = |space: fn(&Point) -> Option<Space>| points.iter().rev().find_map(space);
    let used = average(|point| Some(point.memory?.used_bytes as f64));
    Some(Point {
        at,
        minutes: points.iter().map(|point| point.minutes).sum(),
        cores: Cores {
            total: points.iter().map(|point| point.cores.total).max()?,
            in_use: rounded(average(|point| Some(point.cores.in_use))?, 1),
            most: points
                .iter()
                .map(|point| point.cores.most)
                .max_by(f64::total_cmp)?,
        },
        heat: Heat {
            celsius: average(|point| point.heat.celsius).map(|celsius| rounded(celsius, 1)),
            most_celsius: points
                .iter()
                .filter_map(|point| point.heat.most_celsius)
                .max_by(f64::total_cmp),
            hot_minutes: points
                .iter()
                .filter_map(|point| point.heat.hot_minutes)
                .reduce(|one, other| one + other),
        },
        memory: last(|point| point.memory)
            .zip(used)
            .map(|(memory, used)| Space {
                total_bytes: memory.total_bytes,
                used_bytes: used as u64,
            }),
        disk: last(|point| point.disk),
    })
}
