use crate::{client, home::Home};
use chrono::{DateTime, SecondsFormat, Utc};
use serde::Serialize;
use std::{
    collections::HashMap,
    fs::{self, OpenOptions},
    io::{self, Write},
    sync::{Mutex, PoisonError},
    time::{Duration, Instant},
};

pub const FOLDER: &str = "logs";
pub const KEEP_DAYS: u32 = 7;
const ROOM_FOR_EVERY_LINE: u64 = 2_000_000;
const ROOM_FOR_FAILURES: u64 = 4_000_000;
const SAME_LINE: Duration = Duration::from_secs(60);

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Info,
    Warn,
    Error,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Line {
    v: u8,
    #[serde(serialize_with = "in_milliseconds")]
    at: DateTime<Utc>,
    level: Level,
    source: &'static str,
    pid: u32,
    operation: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    action: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    correlation_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    repeat_count: Option<u32>,
}

impl Line {
    fn new(level: Level, operation: &'static str) -> Self {
        Self {
            v: 1,
            at: Utc::now(),
            level,
            source: env!("CARGO_PKG_NAME"),
            pid: std::process::id(),
            operation,
            name: None,
            action: None,
            code: None,
            ms: None,
            correlation_id: None,
            repeat_count: None,
        }
    }

    pub fn info(operation: &'static str) -> Self {
        Self::new(Level::Info, operation)
    }

    pub fn warn(operation: &'static str) -> Self {
        Self::new(Level::Warn, operation)
    }

    pub fn error(operation: &'static str, error: &io::Error) -> Self {
        let kind = format!("{:?}", error.kind()).to_uppercase();
        Self::new(Level::Error, operation).code(format!("IO_{kind}"))
    }

    pub fn name(mut self, name: &'static str) -> Self {
        self.name = Some(name);
        self
    }

    pub fn action(mut self, action: &'static str) -> Self {
        self.action = Some(action);
        self
    }

    pub fn code(mut self, code: String) -> Self {
        self.code = Some(code);
        self
    }

    pub fn ms(mut self, took: Duration) -> Self {
        self.ms = u64::try_from(took.as_millis()).ok();
        self
    }

    pub fn correlation_id(mut self, id: &str) -> Self {
        self.correlation_id = Some(id.to_owned());
        self
    }

    pub fn write(self, home: &Home) {
        let text = serde_json::to_string(&self).expect("a line has only plain values");
        if self.append(home, &text).is_err() {
            client::say(text);
        }
    }

    fn append(&self, home: &Home, text: &str) -> io::Result<()> {
        home.create_private(FOLDER)?;
        let file = home.day_file(FOLDER, self.at.date_naive());
        let room = if self.level == Level::Info {
            ROOM_FOR_EVERY_LINE
        } else {
            ROOM_FOR_FAILURES
        };
        if fs::metadata(&file).is_ok_and(|file| file.len() >= room) {
            return Ok(());
        }
        OpenOptions::new()
            .create(true)
            .append(true)
            .open(file)?
            .write_all(format!("{text}\n").as_bytes())
    }
}

/// Something that goes wrong all the time is counted, and written once a minute.
#[derive(Default)]
pub struct Repeats(Mutex<HashMap<String, Written>>);

struct Written {
    at: Instant,
    since: u32,
}

impl Repeats {
    pub fn write(&self, mut line: Line, home: &Home) {
        let what = format!(
            "{} {:?} {:?} {:?}",
            line.operation, line.name, line.action, line.code
        );
        let mut written = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(known) = written.get_mut(&what) {
            if known.at.elapsed() < SAME_LINE {
                known.since += 1;
                return;
            }
            line.repeat_count = Some(known.since).filter(|since| *since > 0);
        }
        let now = Written {
            at: Instant::now(),
            since: 0,
        };
        written.insert(what, now);
        line.write(home);
    }
}

pub fn saved(home: &Home) -> String {
    home.day_files(FOLDER)
        .iter()
        .filter_map(|(_, file)| fs::read_to_string(file).ok())
        .collect()
}

fn in_milliseconds<S: serde::Serializer>(at: &DateTime<Utc>, to: S) -> Result<S::Ok, S::Error> {
    to.serialize_str(&at.to_rfc3339_opts(SecondsFormat::Millis, true))
}
