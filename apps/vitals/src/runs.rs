use crate::{
    home::Home,
    processes::{Processes, Tree},
    reading::rounded,
};
use chrono::{DateTime, Days, NaiveDate, SecondsFormat, TimeDelta, Utc};
use serde::{Deserialize, Serialize};
use std::{
    cmp::Reverse,
    collections::{BTreeMap, HashSet},
    fmt,
    fs::{self, OpenOptions},
    io::{self, Write},
    path::Path,
    str::FromStr,
    time::Duration,
};

pub const FOLDER: &str = "runs";
const ACTIVE: &str = "runs/active.json";
const MOST_ACTIVE: usize = 1_000;
pub const LARGEST_PAGE: u32 = 1_000;
const LONGEST_NAME: usize = 200;
const LONGEST_REF: usize = 1_000;
/// Whoever started a run may still tell its end and exit code after the process is gone.
const TIME_TO_TELL: TimeDelta = TimeDelta::seconds(60);
/// Longer without a look means that the computer slept.
const PAUSE: TimeDelta = TimeDelta::seconds(20);
const SHORTEST_FOR_MOST: TimeDelta = TimeDelta::seconds(1);
const BETWEEN_SAVES: TimeDelta = TimeDelta::minutes(1);
const CLOCK_DIFFERENCE_ALLOWED: TimeDelta = TimeDelta::minutes(1);
const LONGEST: TimeDelta = TimeDelta::days(366);
const DAYS_TO_LOOK_BACK: Days = Days::new(14);
const RUNS_TO_LEARN_FROM: usize = 3;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: String,
    pub name: String,
    pub kind: Option<String>,
    #[serde(rename = "ref")]
    pub reference: Option<String>,
    pub pid: Option<u32>,
    pub state: State,
    pub start: DateTime<Utc>,
    pub end: Option<DateTime<Utc>>,
    pub exit_code: Option<i64>,
    pub cores: Option<Cores>,
    pub memory: Option<Memory>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum State {
    Running,
    Ended,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
pub struct Cores {
    pub average: f64,
    pub most: f64,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Memory {
    pub average_bytes: u64,
    pub most_bytes: u64,
}

/// One call about a run. Saying the same again changes nothing.
#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Told {
    pub id: String,
    pub name: Option<String>,
    pub kind: Option<String>,
    #[serde(rename = "ref")]
    pub reference: Option<String>,
    pub pid: Option<u32>,
    pub state: Option<State>,
    pub start: Option<DateTime<Utc>>,
    pub end: Option<DateTime<Utc>>,
    pub exit_code: Option<i64>,
}

#[derive(Default)]
pub struct Page {
    pub limit: Option<usize>,
    pub before: Option<Place>,
}

pub struct Found {
    pub runs: Vec<Run>,
    pub older: Option<Place>,
}

#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub struct Place {
    start: DateTime<Utc>,
    id: String,
}

#[derive(Debug)]
pub enum Refusal {
    Wrong(&'static str),
    Unknown,
    TooMany,
    NotSaved(io::Error),
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct Active {
    run: Run,
    meter: Option<Meter>,
    gone: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct Meter {
    process_started: u64,
    looked: DateTime<Utc>,
    cpu: Duration,
    used: Duration,
    watched: Duration,
    most_cores: Option<f64>,
    looks: u32,
    memory_sum: u128,
    most_memory: u64,
    #[serde(default)]
    using: Using,
    #[serde(default)]
    cpu_at_last_look: Duration,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize)]
pub struct Using {
    pub cores: f64,
    pub memory_bytes: u64,
    pub occupied_bytes: u64,
}

#[derive(Default)]
pub struct Runs {
    active: BTreeMap<String, Active>,
    saved: Option<DateTime<Utc>>,
}

impl Runs {
    pub fn open(home: &Home) -> Self {
        let active = fs::read_to_string(home.path(ACTIVE))
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok());
        Self {
            active: active.unwrap_or_default(),
            saved: None,
        }
    }

    pub fn needs_processes(&self) -> bool {
        self.active.values().any(|active| active.run.pid.is_some())
    }

    pub fn using(&self, id: &str) -> Option<Using> {
        Some(self.active.get(id)?.meter.as_ref()?.using)
    }

    pub fn tell(
        &mut self,
        told: Told,
        now: DateTime<Utc>,
        look: impl FnOnce() -> Processes,
        home: &Home,
    ) -> Result<Run, Refusal> {
        told.check()?;
        let ends = told.ends();
        if let Some(active) = self.active.get_mut(&told.id) {
            if !ends {
                return Ok(active.shown());
            }
            let end = told.end.unwrap_or(now);
            check_times(active.run.start, end, now)?;
            active.look(now, &look());
            return self.finish(&told.id, end, told.exit_code, home);
        }
        if let Some(saved) = already_ended(home, &told, now) {
            return Ok(saved);
        }
        let run = told.into_run(now, ends)?;
        if ends {
            keep(home, &run)?;
            return Ok(run);
        }
        if self.active.len() >= MOST_ACTIVE {
            return Err(Refusal::TooMany);
        }
        let mut active = Active {
            run: run.clone(),
            meter: None,
            gone: None,
        };
        if run.pid.is_some() {
            active.look(now, &look());
        }
        self.active.insert(run.id.clone(), active);
        self.save_active(home)?;
        Ok(run)
    }

    pub fn look(
        &mut self,
        now: DateTime<Utc>,
        processes: &Processes,
        home: &Home,
    ) -> io::Result<()> {
        for active in self.active.values_mut() {
            active.look(now, processes);
        }
        let over: Vec<(String, DateTime<Utc>)> = self
            .active
            .iter()
            .filter_map(|(id, active)| Some((id.clone(), active.gone?)))
            .filter(|(_, gone)| now - *gone > TIME_TO_TELL)
            .collect();
        for (id, gone) in over {
            self.finish(&id, gone, None, home)
                .map_err(io::Error::other)?;
        }
        if self.saved.is_none_or(|saved| now - saved >= BETWEEN_SAVES) {
            self.save_active(home)?;
            self.saved = Some(now);
        }
        Ok(())
    }

    pub fn between(
        &self,
        home: &Home,
        from: DateTime<Utc>,
        to: DateTime<Utc>,
        Page { limit, before }: &Page,
    ) -> Found {
        let is_wanted = |run: &Run| {
            let is_older = before.as_ref().is_none_or(|before| run.place() < *before);
            is_older && run.start < to && run.end.is_none_or(|end| end >= from)
        };
        let limit = limit.unwrap_or(usize::MAX);
        let last_day = before.as_ref().map_or(to, |before| to.min(before.start));
        let mut seen = HashSet::new();
        let mut runs: Vec<Run> = Vec::new();
        for (day, file) in home.day_files(FOLDER).into_iter().rev() {
            if !(from.date_naive()..=last_day.date_naive()).contains(&day) {
                continue;
            }
            let starts_later = |run: &&Run| run.start.date_naive() > day;
            if runs.iter().filter(starts_later).count() > limit {
                break;
            }
            let more = lines(&file).into_iter().filter(is_wanted);
            runs.extend(more.filter(|run| seen.insert(run.id.clone())));
        }
        let active = self.active.values().map(Active::shown).filter(is_wanted);
        runs.extend(active.filter(|run| seen.insert(run.id.clone())));
        runs.sort_by_key(|run| Reverse(run.place()));
        let is_cut = runs.len() > limit;
        runs.truncate(limit);
        let older = runs.last().filter(|_| is_cut).map(Run::place);
        Found { runs, older }
    }

    fn save_active(&self, home: &Home) -> io::Result<()> {
        home.create_private(FOLDER)?;
        home.replace(ACTIVE, &serde_json::to_string(&self.active)?)
    }

    fn finish(
        &mut self,
        id: &str,
        end: DateTime<Utc>,
        exit_code: Option<i64>,
        home: &Home,
    ) -> Result<Run, Refusal> {
        let Some(active) = self.active.get(id) else {
            return Err(Refusal::Unknown);
        };
        let run = Run {
            state: State::Ended,
            end: Some(end),
            exit_code,
            ..active.shown()
        };
        keep(home, &run)?;
        self.active.remove(id);
        self.save_active(home)?;
        Ok(run)
    }
}

impl Run {
    fn place(&self) -> Place {
        Place {
            start: self.start,
            id: self.id.clone(),
        }
    }
}

impl fmt::Display for Place {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        let start = self.start.to_rfc3339_opts(SecondsFormat::AutoSi, true);
        write!(out, "{start}/{}", self.id)
    }
}

impl FromStr for Place {
    type Err = &'static str;

    fn from_str(text: &str) -> Result<Self, Self::Err> {
        text.split_once('/')
            .and_then(|(start, id)| {
                Some(Self {
                    start: start.parse().ok()?,
                    id: id.to_owned(),
                })
            })
            .ok_or("before takes the older of the last answer.")
    }
}

impl Active {
    fn shown(&self) -> Run {
        Run {
            cores: self.meter.as_ref().and_then(Meter::cores),
            memory: self.meter.as_ref().and_then(Meter::memory),
            ..self.run.clone()
        }
    }

    fn look(&mut self, now: DateTime<Utc>, processes: &Processes) {
        let Some(pid) = self.run.pid.filter(|_| self.gone.is_none()) else {
            return;
        };
        // KEEP: Two callers read the processes at once; the older reading may not know this run yet.
        let looked = self.meter.as_ref().map(|meter| meter.looked);
        if looked.is_some_and(|looked| looked > now && looked - now <= PAUSE) {
            return;
        }
        match (processes.tree(pid), &mut self.meter) {
            (Some(tree), Some(meter)) if tree.started == meter.process_started => {
                meter.look(now, &tree);
            }
            (Some(tree), None) => self.meter = Some(Meter::starting(now, &tree)),
            _ => self.gone = Some(self.meter.as_ref().map_or(now, |meter| meter.looked)),
        }
    }
}

impl Meter {
    fn starting(now: DateTime<Utc>, tree: &Tree) -> Self {
        Self {
            process_started: tree.started,
            looked: now,
            cpu: tree.cpu,
            used: Duration::ZERO,
            watched: Duration::ZERO,
            most_cores: None,
            looks: 1,
            memory_sum: tree.memory_bytes.into(),
            most_memory: tree.memory_bytes,
            using: Using {
                cores: 0.0,
                memory_bytes: tree.memory_bytes,
                occupied_bytes: tree.occupied_bytes,
            },
            cpu_at_last_look: tree.cpu,
        }
    }

    fn look(&mut self, now: DateTime<Utc>, tree: &Tree) {
        let since = now - self.looked;
        let used = tree.cpu.saturating_sub(self.cpu);
        if since > TimeDelta::zero() && since <= PAUSE {
            let watched = since.to_std().unwrap_or_default();
            self.used += used;
            self.watched += watched;
            if since >= SHORTEST_FOR_MOST || self.most_cores.is_none() {
                let cores = used.as_secs_f64() / watched.as_secs_f64();
                self.most_cores = Some(self.most_cores.map_or(cores, |most| most.max(cores)));
                let used = tree.cpu.saturating_sub(self.cpu_at_last_look);
                self.using.cores = used.as_secs_f64() / watched.as_secs_f64();
            }
        }
        self.looked = now;
        self.cpu_at_last_look = tree.cpu;
        self.cpu = self.cpu.max(tree.cpu);
        self.looks += 1;
        self.memory_sum += u128::from(tree.memory_bytes);
        self.most_memory = self.most_memory.max(tree.memory_bytes);
        self.using.memory_bytes = tree.memory_bytes;
        self.using.occupied_bytes = tree.occupied_bytes;
    }

    fn cores(&self) -> Option<Cores> {
        let average = self.used.as_secs_f64() / self.watched.as_secs_f64();
        Some(Cores {
            average: rounded(average, 2),
            most: rounded(self.most_cores?, 2),
        })
    }

    fn memory(&self) -> Option<Memory> {
        Some(Memory {
            average_bytes: (self.memory_sum / u128::from(self.looks)) as u64,
            most_bytes: self.most_memory,
        })
    }
}

impl Told {
    pub fn ends(&self) -> bool {
        self.state == Some(State::Ended) || self.end.is_some() || self.exit_code.is_some()
    }

    fn check(&self) -> Result<(), Refusal> {
        let one_line = |text: &str| {
            let length = text.chars().count();
            (1..=LONGEST_NAME).contains(&length) && !text.chars().any(char::is_control)
        };
        if !one_line(&self.id) {
            return Err(Refusal::Wrong(
                "Send an id of 1 to 200 letters on one line.",
            ));
        }
        let texts = [&self.name, &self.kind];
        if !texts.into_iter().flatten().all(|text| one_line(text)) {
            return Err(Refusal::Wrong(
                "A name and a kind have 1 to 200 letters on one line.",
            ));
        }
        let reference = self.reference.as_deref().unwrap_or_default();
        if reference.chars().count() > LONGEST_REF {
            return Err(Refusal::Wrong("A ref has at most 1000 letters."));
        }
        Ok(())
    }

    fn into_run(self, now: DateTime<Utc>, ended: bool) -> Result<Run, Refusal> {
        if ended && (self.start.is_none() || self.name.is_none()) {
            return Err(Refusal::Unknown);
        }
        let name = self.name.ok_or(Refusal::Wrong("Send a name."))?;
        let start = self.start.unwrap_or(now);
        let end = ended.then(|| self.end.unwrap_or(now));
        check_times(start, end.unwrap_or(now.max(start)), now)?;
        Ok(Run {
            id: self.id,
            name,
            kind: self.kind,
            reference: self.reference,
            pid: self.pid,
            state: if ended { State::Ended } else { State::Running },
            start,
            end,
            exit_code: self.exit_code,
            cores: None,
            memory: None,
        })
    }
}

fn check_times(
    start: DateTime<Utc>,
    end: DateTime<Utc>,
    now: DateTime<Utc>,
) -> Result<(), Refusal> {
    if start > end || end > now + CLOCK_DIFFERENCE_ALLOWED {
        return Err(Refusal::Wrong(
            "A run starts before it ends, and neither is in the future.",
        ));
    }
    if end - start > LONGEST {
        return Err(Refusal::Wrong("A run lasts at most a year."));
    }
    Ok(())
}

pub fn last_named(home: &Home, name: &str, today: NaiveDate) -> Vec<Run> {
    let oldest = today - DAYS_TO_LOOK_BACK;
    let mut seen = HashSet::new();
    let days = home.day_files(FOLDER).into_iter().rev();
    days.take_while(|(day, _)| *day >= oldest)
        .flat_map(|(_, file)| lines(&file).into_iter().rev())
        .filter(|run| run.name == name && run.memory.is_some())
        .filter(|run| seen.insert(run.id.clone()))
        .take(RUNS_TO_LEARN_FROM)
        .collect()
}

fn already_ended(home: &Home, told: &Told, now: DateTime<Utc>) -> Option<Run> {
    let yesterday = now - TimeDelta::days(1);
    let days: HashSet<NaiveDate> = [Some(now), Some(yesterday), told.start, told.end]
        .into_iter()
        .flatten()
        .map(|time| time.date_naive())
        .collect();
    days.into_iter()
        .flat_map(|day| lines(&home.day_file(FOLDER, day)))
        .find(|run| run.id == told.id)
}

/// Written into the file of each day the run touched, so a span opens only its own days.
fn keep(home: &Home, run: &Run) -> Result<(), Refusal> {
    home.create_private(FOLDER).map_err(Refusal::NotSaved)?;
    let text = serde_json::to_string(run).expect("a run has only plain values");
    let last = run.end.unwrap_or(run.start).date_naive();
    let mut day = run.start.date_naive();
    while day <= last {
        OpenOptions::new()
            .create(true)
            .append(true)
            .open(home.day_file(FOLDER, day))
            .and_then(|mut file| file.write_all(format!("{text}\n").as_bytes()))
            .map_err(Refusal::NotSaved)?;
        day = day + Days::new(1);
    }
    Ok(())
}

fn lines(file: &Path) -> Vec<Run> {
    fs::read_to_string(file)
        .unwrap_or_default()
        .lines()
        .filter_map(|line| serde_json::from_str(line).ok())
        .collect()
}

impl From<io::Error> for Refusal {
    fn from(error: io::Error) -> Self {
        Self::NotSaved(error)
    }
}

impl std::error::Error for Refusal {}

impl fmt::Display for Refusal {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Wrong(why) => out.write_str(why),
            Self::Unknown => out.write_str(
                "No run with this id is running. To add one that is over, send its start and name, too.",
            ),
            Self::TooMany => write!(out, "{MOST_ACTIVE} runs are running already. End some first."),
            Self::NotSaved(error) => write!(out, "The run could not be saved: {error}"),
        }
    }
}
