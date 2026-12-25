use crate::{client, processes, reading::rounded, serve::PORT};
use chrono::{DateTime, SubsecRound, Utc};
use serde::{Deserialize, Serialize};
use std::{fmt, time::Instant};

const A_DAY: f64 = 24.0 * 60.0 * 60.0;

/// What this program itself uses since it started.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnUse {
    pub since: DateTime<Utc>,
    pub cores: f64,
    pub memory_bytes: u64,
    pub written_bytes_per_day: Option<u64>,
}

pub struct Start {
    at: DateTime<Utc>,
    clock: Instant,
}

impl Start {
    pub fn now() -> Self {
        Self {
            at: Utc::now().trunc_subsecs(0),
            clock: Instant::now(),
        }
    }

    pub fn own_use(&self) -> Option<OwnUse> {
        let used = processes::used_by(std::process::id())?;
        let seconds = self.clock.elapsed().as_secs_f64().max(1.0);
        let per_day = |bytes: u64| (bytes as f64 / seconds * A_DAY) as u64;
        Some(OwnUse {
            since: self.at,
            cores: rounded(used.cpu.as_secs_f64() / seconds, 4),
            memory_bytes: used.memory_bytes,
            written_bytes_per_day: used.written_bytes.map(per_day),
        })
    }
}

/// A command lives for a second; what counts is the program that watches all day.
pub fn of_the_running_one() -> Option<OwnUse> {
    let (_, answer) = client::ask(PORT, "GET", "/", "").ok()?;
    let answer: serde_json::Value = serde_json::from_str(&answer).ok()?;
    serde_json::from_value(answer["self"].clone()).ok()
}

impl fmt::Display for OwnUse {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        let megabytes = |bytes: u64| bytes as f64 / (1024.0 * 1024.0);
        let (cores, memory) = (self.cores * 100.0, megabytes(self.memory_bytes));
        write!(out, "{cores:.1}% of a core, {memory:.0} MB of memory")?;
        match self.written_bytes_per_day {
            Some(bytes) => write!(out, ", writes {:.0} MB a day", megabytes(bytes)),
            None => Ok(()),
        }
    }
}
