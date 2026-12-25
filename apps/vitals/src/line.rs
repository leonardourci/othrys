use crate::{
    history::CoresUsed,
    home::Home,
    log::Line,
    processes::{Processes, Tree},
    reading::Space,
    runs::{Run, Using},
    watch::EVERY,
};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::{fmt, fs, io, time::Duration};

const FILE: &str = "line.json";
const LOGGED_AS: &str = "vitals.line";
const MOST_JOBS: usize = 1_000;
const LONGEST_TEXT: usize = 200;
const LONGEST_REF: usize = 1_000;
const MOST_PASSES: u32 = 5;
// Waiting is counted in looks, one every five seconds: a clock can jump, and goes on while the computer sleeps.
// A late look counts for those it missed, up to four.
const LOOKS_FOR_OTHERS_TO_STOP: u32 = 120;
const LOOKS_UNTIL_STUCK: u32 = 360;
const LOOKS_UNTIL_IDLE: u32 = 120;
const LOOKS_WITHOUT_A_WORD: u32 = 6;
const LOOKS_TO_COME_BACK: u32 = 3;
const MOST_LOOKS_IN_ONE: f64 = 4.0;

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Asked {
    pub id: String,
    pub name: String,
    pub kind: Option<String>,
    #[serde(rename = "ref")]
    pub reference: Option<String>,
    pub pid: u32,
    #[serde(flatten)]
    pub needs: Needs,
    pub now: bool,
    /// The place it last heard, which gives it back when the saved line was lost.
    pub position: Option<usize>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Needs {
    pub cores: Option<f64>,
    pub memory_bytes: Option<u64>,
    pub disk_bytes: Option<u64>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Job {
    pub id: String,
    pub name: String,
    pub kind: Option<String>,
    #[serde(rename = "ref")]
    pub reference: Option<String>,
    pub pid: u32,
    pub state: State,
    pub since: DateTime<Utc>,
    pub start: Option<DateTime<Utc>>,
    #[serde(flatten)]
    pub needs: Needs,
    pub alone: Option<Alone>,
    pub waits_for: Option<WaitsFor>,
    pub position: Option<usize>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum State {
    Waiting,
    Running,
    /// Taken out by somebody; kept until whoever waits has heard it.
    Removed,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct Change {
    pub id: String,
    #[serde(flatten)]
    pub action: Action,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum Action {
    StartNow,
    ToFront,
    MoveBefore { before: String },
    Remove,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Alone {
    UnknownNeeds,
    AllThereIs,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum WaitsFor {
    Memory,
    Cores,
    Disk,
    Turn,
}

const LEAST_CPU_PER_LOOK: Duration = Duration::from_millis(250);
const RESOURCES: [WaitsFor; 3] = [WaitsFor::Memory, WaitsFor::Cores, WaitsFor::Disk];

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shown {
    pub running: Vec<Job>,
    pub waiting: Vec<Job>,
    pub stuck_since: Option<DateTime<Utc>>,
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Machine {
    pub cores: Option<CoresUsed>,
    pub memory: Option<Space>,
    pub disk: Option<Space>,
}

#[derive(Debug)]
pub enum Refusal {
    Wrong(&'static str),
    NotWaiting,
    TooMany,
}

#[derive(Default)]
pub struct WaitingLine {
    places: Vec<Place>,
    looks_to_come_back: Option<u32>,
    looks_without_a_start: u32,
    waiting_since: Option<DateTime<Utc>>,
    is_changed: bool,
    is_unsaved: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Place {
    job: Job,
    process: Option<Seen>,
    last_heard: Option<usize>,
    passed: u32,
    looks: u32,
    looks_without_a_word: u32,
    looks_for_others: u32,
    looks_idle: u32,
    logged: Vec<WaitsFor>,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
struct Seen {
    started: u64,
    cpu: Duration,
}

pub fn looks_in(passed: Duration) -> u32 {
    let looks = passed.as_secs_f64() / EVERY.to_std().unwrap_or_default().as_secs_f64();
    looks.round().clamp(1.0, MOST_LOOKS_IN_ONE) as u32
}

impl WaitingLine {
    pub fn open(home: &Home) -> Self {
        let saved = fs::read_to_string(home.path(FILE))
            .and_then(|text| serde_json::from_str(&text).map_err(io::Error::from));
        let places = saved.unwrap_or_else(|error| {
            if error.kind() != io::ErrorKind::NotFound {
                Line::error(LOGGED_AS, &error).action("read").write(home);
            }
            Vec::new()
        });
        Self {
            places,
            ..Self::default()
        }
    }

    pub fn is_empty(&self) -> bool {
        self.places.is_empty()
    }

    pub fn needs_disk(&self) -> bool {
        self.waiting()
            .any(|place| place.job.needs.disk_bytes.is_some())
    }

    pub fn shown(&self) -> Shown {
        let is_stuck = self.looks_without_a_start >= LOOKS_UNTIL_STUCK;
        let running = self.places.iter().filter(|place| place.is(State::Running));
        Shown {
            running: running.map(|place| place.job.clone()).collect(),
            waiting: self
                .waiting()
                .enumerate()
                .map(|(before, place)| Job {
                    position: Some(before + 1),
                    ..place.job.clone()
                })
                .collect(),
            stuck_since: self.waiting_since.filter(|_| is_stuck),
        }
    }

    pub fn ask(
        &mut self,
        asked: Asked,
        now: DateTime<Utc>,
        last_runs: impl FnOnce() -> Vec<Run>,
        machine: impl FnOnce() -> Machine,
        using: impl Fn(&str) -> Option<Using>,
        home: &Home,
    ) -> Result<Job, Refusal> {
        asked.check()?;
        let id = asked.id.clone();
        let is_coming_back = self.is_coming_back();
        let known = self.places.iter_mut().find(|place| place.job.id == id);
        if let Some(place) = known {
            // KEEP: While others are still missing, the place it hears now is not the one it had.
            if !is_coming_back {
                place.last_heard = asked.position;
            }
            place.looks_without_a_word = 0;
            return Ok(self.job(&id));
        }
        if self.places.len() >= MOST_JOBS {
            return Err(Refusal::TooMany);
        }
        let needs = asked.needs.or_as_last_time(last_runs);
        let machine = machine();
        let starts_now = asked.now;
        let at = self.join(asked, needs, &machine, now);
        if starts_now {
            self.start(at, "now", now, home);
        }
        self.decide(&machine, using, now, home);
        self.save(home);
        Ok(self.job(&id))
    }

    pub fn change(
        &mut self,
        change: &Change,
        who: &'static str,
        machine: impl FnOnce() -> Machine,
        using: impl Fn(&str) -> Option<Using>,
        now: DateTime<Utc>,
        home: &Home,
    ) -> Result<Shown, Refusal> {
        let at = self.waits_at(&change.id)?;
        let to = match &change.action {
            Action::ToFront => 0,
            Action::MoveBefore { before } => self.waits_at(before)?,
            Action::StartNow | Action::Remove => at,
        };
        self.places[at]
            .log(change.action.word())
            .name(who)
            .write(home);
        match change.action {
            Action::StartNow => self.start(at, "now", now, home),
            Action::Remove => self.places[at].job.state = State::Removed,
            Action::ToFront | Action::MoveBefore { .. } => {
                let place = self.places.remove(at);
                self.places.insert(to - usize::from(at < to), place);
            }
        }
        self.is_changed = true;
        self.decide(&machine(), using, now, home);
        self.save(home);
        Ok(self.shown())
    }

    fn waits_at(&self, id: &str) -> Result<usize, Refusal> {
        self.places
            .iter()
            .position(|place| place.job.id == id && place.is(State::Waiting))
            .ok_or(Refusal::NotWaiting)
    }

    pub fn end(&mut self, id: &str) -> bool {
        let before = self.places.len();
        self.places.retain(|place| place.job.id != id);
        let was_here = self.places.len() < before;
        self.is_changed |= was_here;
        was_here
    }

    pub fn look(
        &mut self,
        processes: &Processes,
        machine: &Machine,
        using: impl Fn(&str) -> Option<Using>,
        looks: u32,
        now: DateTime<Utc>,
        home: &Home,
    ) {
        self.let_go(processes, home);
        for place in &mut self.places {
            if place.is(State::Running) {
                place.notice_idle(processes.tree(place.job.pid), looks, home);
            } else {
                place.looks += looks;
            }
        }
        self.looks_to_come_back = self.looks_to_come_back.map(|looks| looks.saturating_sub(1));
        self.decide(machine, &using, now, home);
        self.stop_waiting_for_others(looks, now, home);
        self.notice_stuck(looks, now, home);
        self.save(home);
    }

    pub fn decide(
        &mut self,
        machine: &Machine,
        using: impl Fn(&str) -> Option<Using>,
        now: DateTime<Utc>,
        home: &Home,
    ) {
        if self.is_coming_back() {
            return;
        }
        let mut nobody_may_pass = false;
        for at in 0..self.places.len() {
            if !self.places[at].is(State::Waiting) {
                continue;
            }
            let missing = if nobody_may_pass {
                Some(WaitsFor::Turn)
            } else {
                self.missing(&self.places[at].job, machine, &using)
            };
            match missing {
                Some(missing) => {
                    self.places[at].wait_for(missing, home);
                    nobody_may_pass |= self.places[at].passed >= MOST_PASSES;
                }
                None => {
                    self.start(at, "room", now, home);
                    let is_passed_enough =
                        |place: &Place| place.is(State::Waiting) && place.passed >= MOST_PASSES;
                    nobody_may_pass = self.places[..at].iter().any(is_passed_enough);
                }
            }
        }
    }

    fn is_coming_back(&self) -> bool {
        self.looks_to_come_back.is_some_and(|looks| looks > 0)
    }

    fn waiting(&self) -> impl Iterator<Item = &Place> {
        self.places.iter().filter(|place| place.is(State::Waiting))
    }

    fn holding(&self) -> impl Iterator<Item = &Place> {
        let is_holding = |place: &&Place| place.is(State::Running) && !place.is_idle();
        self.places.iter().filter(is_holding)
    }

    fn job(&self, id: &str) -> Job {
        let mut waiting = self.shown().waiting.into_iter();
        let others = || {
            Some(
                self.places
                    .iter()
                    .find(|place| place.job.id == id)?
                    .job
                    .clone(),
            )
        };
        waiting
            .find(|job| job.id == id)
            .or_else(others)
            .expect("it has a place")
    }

    fn join(&mut self, asked: Asked, needs: Needs, machine: &Machine, now: DateTime<Utc>) -> usize {
        if asked.position.is_some() {
            self.looks_to_come_back.get_or_insert(LOOKS_TO_COME_BACK);
        }
        let stands_behind = |place: &Place| {
            let after = place.last_heard > asked.position || place.last_heard.is_none();
            place.is(State::Waiting) && after
        };
        let at = asked
            .position
            .and_then(|_| self.places.iter().position(stands_behind))
            .unwrap_or(self.places.len());
        let job = Job {
            id: asked.id,
            name: asked.name,
            kind: asked.kind,
            reference: asked.reference,
            pid: asked.pid,
            state: State::Waiting,
            since: now,
            start: None,
            needs,
            alone: needs.alone_on(machine),
            waits_for: Some(WaitsFor::Turn),
            position: None,
        };
        let place = Place {
            job,
            process: None,
            last_heard: asked.position,
            passed: 0,
            looks: 0,
            looks_without_a_word: 0,
            looks_for_others: 0,
            looks_idle: 0,
            logged: Vec::new(),
        };
        self.places.insert(at, place);
        self.is_changed = true;
        at
    }

    fn missing(
        &self,
        job: &Job,
        machine: &Machine,
        using: impl Fn(&str) -> Option<Using>,
    ) -> Option<WaitsFor> {
        let somebody_is_alone = self.holding().any(|place| place.job.alone.is_some());
        if somebody_is_alone || (job.alone.is_some() && self.holding().next().is_some()) {
            return Some(WaitsFor::Turn);
        }
        if job.alone.is_some() {
            return None;
        }
        RESOURCES.into_iter().find(|resource| {
            let (Some(need), Some(stock)) = (job.needs.of(*resource), machine.of(*resource)) else {
                return false;
            };
            let mut part_of_used = 0.0;
            let mut kept_for_jobs = 0.0;
            for place in self.places.iter().filter(|place| place.is(State::Running)) {
                let using = using(&place.job.id).unwrap_or_default();
                let used = using.of(*resource);
                let promised = place.job.needs.of(*resource).unwrap_or_default();
                part_of_used += using.part_of_used(*resource);
                kept_for_jobs += if place.is_idle() {
                    used
                } else {
                    used.max(promised)
                };
            }
            let used_by_others = (stock.used - part_of_used).max(0.0);
            need > 0.0 && need > stock.total - used_by_others - kept_for_jobs
        })
    }

    fn start(&mut self, at: usize, why: &'static str, now: DateTime<Utc>, home: &Home) {
        for place in &mut self.places[..at] {
            place.passed += u32::from(place.is(State::Waiting));
        }
        let place = &mut self.places[at];
        place.job.state = State::Running;
        place.job.start = Some(now);
        place.job.waits_for = None;
        place
            .log("start")
            .name(why)
            .ms(EVERY.to_std().unwrap_or_default() * place.looks)
            .write(home);
        self.is_changed = true;
        self.moves_on(home);
    }

    fn stop_waiting_for_others(&mut self, looks: u32, now: DateTime<Utc>, home: &Home) {
        if self.is_coming_back() || self.holding().next().is_some() {
            return;
        }
        let first = self
            .places
            .iter()
            .position(|place| place.is(State::Waiting));
        let Some(at) = first else {
            return;
        };
        self.places[at].looks_for_others += looks;
        if self.places[at].looks_for_others >= LOOKS_FOR_OTHERS_TO_STOP {
            self.start(at, "waited_long_enough", now, home);
        }
    }

    fn notice_stuck(&mut self, looks: u32, now: DateTime<Utc>, home: &Home) {
        if self.waiting().next().is_none() {
            self.moves_on(home);
            return;
        }
        self.waiting_since.get_or_insert(now);
        let was_stuck = self.looks_without_a_start >= LOOKS_UNTIL_STUCK;
        self.looks_without_a_start += looks;
        if !was_stuck && self.looks_without_a_start >= LOOKS_UNTIL_STUCK {
            Line::warn(LOGGED_AS).action("stuck").write(home);
        }
    }

    fn moves_on(&mut self, home: &Home) {
        if self.looks_without_a_start >= LOOKS_UNTIL_STUCK {
            Line::info(LOGGED_AS).action("back").write(home);
        }
        self.looks_without_a_start = 0;
        self.waiting_since = None;
    }

    fn let_go(&mut self, processes: &Processes, home: &Home) {
        let before = self.places.len();
        let mut is_newly_seen = false;
        self.places.retain_mut(|place| {
            let was_seen = place.process.is_some();
            let why = if !place.is_alive(processes) {
                "gone"
            } else if place.is_silent() {
                "silent"
            } else {
                is_newly_seen |= !was_seen && place.process.is_some();
                return true;
            };
            place.log(why).write(home);
            false
        });
        self.is_changed |= is_newly_seen || self.places.len() < before;
    }

    pub fn save(&mut self, home: &Home) {
        if !self.is_changed {
            return;
        }
        let text = serde_json::to_string(&self.places).expect("a line has only plain values");
        let saved = home.replace(FILE, &text);
        match &saved {
            Err(error) if !self.is_unsaved => {
                Line::error(LOGGED_AS, error).action("save").write(home);
            }
            Ok(()) if self.is_unsaved => Line::info(LOGGED_AS).action("saved").write(home),
            _ => {}
        }
        self.is_unsaved = saved.is_err();
        self.is_changed = self.is_unsaved;
    }
}

impl Place {
    fn is(&self, state: State) -> bool {
        self.job.state == state
    }

    fn is_idle(&self) -> bool {
        self.looks_idle >= LOOKS_UNTIL_IDLE
    }

    fn is_alive(&mut self, processes: &Processes) -> bool {
        let Some(Tree { started, cpu, .. }) = processes.tree(self.job.pid) else {
            // KEEP: A container may hide it, or it came after this reading. Then only silence says that it is gone.
            return self.process.is_none();
        };
        self.process.get_or_insert(Seen { started, cpu }).started == started
    }

    /// It started by itself while nobody answered, so its process lives but asks no more.
    fn is_silent(&mut self) -> bool {
        let is_seen_running = self.is(State::Running) && self.process.is_some();
        if is_seen_running {
            return false;
        }
        self.looks_without_a_word += 1;
        self.looks_without_a_word > LOOKS_WITHOUT_A_WORD
    }

    fn notice_idle(&mut self, tree: Option<Tree>, looks: u32, home: &Home) {
        let (Some(tree), Some(seen)) = (tree, &mut self.process) else {
            return;
        };
        let has_lost_a_child = tree.cpu < seen.cpu;
        let works = has_lost_a_child || tree.cpu - seen.cpu >= LEAST_CPU_PER_LOOK * looks;
        seen.cpu = tree.cpu;
        let was_idle = self.is_idle();
        self.looks_idle = if works { 0 } else { self.looks_idle + looks };
        if self.is_idle() != was_idle {
            let action = if was_idle { "works_again" } else { "idle" };
            self.log(action).write(home);
        }
    }

    fn wait_for(&mut self, missing: WaitsFor, home: &Home) {
        self.job.waits_for = Some(missing);
        if !self.logged.contains(&missing) {
            self.logged.push(missing);
            self.log("wait").name(missing.word()).write(home);
        }
    }

    fn log(&self, action: &'static str) -> Line {
        Line::info(LOGGED_AS)
            .action(action)
            .correlation_id(&self.job.id)
    }
}

impl Action {
    fn word(&self) -> &'static str {
        match self {
            Self::StartNow => "start_now",
            Self::ToFront => "to_front",
            Self::MoveBefore { .. } => "move_before",
            Self::Remove => "remove",
        }
    }
}

impl Asked {
    fn check(&self) -> Result<(), Refusal> {
        let is_for_logs = |letter: char| letter.is_ascii_alphanumeric() || "-_.".contains(letter);
        if !(1..=LONGEST_TEXT).contains(&self.id.len()) || !self.id.chars().all(is_for_logs) {
            return Err(Refusal::Wrong(
                "Send an id of 1 to 200 letters, digits, dots, dashes or underscores.",
            ));
        }
        let is_one_line = |text: &String| {
            let length = text.chars().count();
            (1..=LONGEST_TEXT).contains(&length) && !text.chars().any(char::is_control)
        };
        if !is_one_line(&self.name) || !self.kind.as_ref().is_none_or(is_one_line) {
            return Err(Refusal::Wrong(
                "Send a name of 1 to 200 letters on one line; a kind has as many.",
            ));
        }
        let reference = self.reference.as_deref().unwrap_or_default();
        if reference.chars().count() > LONGEST_REF {
            return Err(Refusal::Wrong("A ref has at most 1000 letters."));
        }
        if self.pid == 0 {
            return Err(Refusal::Wrong(
                "Send the pid of the process that waits; its place is free when it is gone.",
            ));
        }
        if self.needs.cores.is_some_and(|cores| cores < 0.0) {
            return Err(Refusal::Wrong("cores cannot be less than 0."));
        }
        Ok(())
    }
}

impl Needs {
    fn or_as_last_time(self, last_runs: impl FnOnce() -> Vec<Run>) -> Self {
        if self.cores.is_some() && self.memory_bytes.is_some() {
            return self;
        }
        let runs = last_runs();
        let cores = runs.iter().filter_map(|run| Some(run.cores?.average));
        let memory = runs.iter().filter_map(|run| Some(run.memory?.most_bytes));
        Self {
            cores: self.cores.or(cores.reduce(f64::max)),
            memory_bytes: self.memory_bytes.or(memory.max()),
            ..self
        }
    }

    fn alone_on(&self, machine: &Machine) -> Option<Alone> {
        let is_too_much = |resource: WaitsFor| {
            let all = machine.of(resource).map(|stock| stock.total);
            self.of(resource)
                .zip(all)
                .is_some_and(|(need, all)| need >= all)
        };
        if RESOURCES.into_iter().any(is_too_much) {
            Some(Alone::AllThereIs)
        } else if self.cores.is_none() && self.memory_bytes.is_none() {
            Some(Alone::UnknownNeeds)
        } else {
            None
        }
    }

    fn of(&self, resource: WaitsFor) -> Option<f64> {
        match resource {
            WaitsFor::Memory => self.memory_bytes.map(|bytes| bytes as f64),
            WaitsFor::Cores => self.cores,
            WaitsFor::Disk => self.disk_bytes.map(|bytes| bytes as f64),
            WaitsFor::Turn => None,
        }
    }
}

struct Stock {
    total: f64,
    used: f64,
}

impl Machine {
    fn of(&self, resource: WaitsFor) -> Option<Stock> {
        let bytes = |space: Space| Stock {
            total: space.total_bytes as f64,
            used: space.used_bytes as f64,
        };
        match resource {
            WaitsFor::Memory => self.memory.map(bytes),
            WaitsFor::Cores => self.cores.map(|cores| Stock {
                total: cores.total as f64,
                used: cores.in_use,
            }),
            WaitsFor::Disk => self.disk.map(bytes),
            WaitsFor::Turn => None,
        }
    }
}

impl Using {
    fn of(&self, resource: WaitsFor) -> f64 {
        match resource {
            WaitsFor::Memory => self.memory_bytes as f64,
            WaitsFor::Cores => self.cores,
            WaitsFor::Disk | WaitsFor::Turn => 0.0,
        }
    }

    fn part_of_used(&self, resource: WaitsFor) -> f64 {
        match resource {
            WaitsFor::Memory => self.occupied_bytes as f64,
            _ => self.of(resource),
        }
    }
}

impl WaitsFor {
    fn word(self) -> &'static str {
        match self {
            Self::Memory => "memory",
            Self::Cores => "cores",
            Self::Disk => "disk",
            Self::Turn => "turn",
        }
    }
}

impl std::error::Error for Refusal {}

impl fmt::Display for Refusal {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Wrong(why) => out.write_str(why),
            Self::NotWaiting => out.write_str("No job with this id waits in the line."),
            Self::TooMany => write!(out, "{MOST_JOBS} jobs are in the line already."),
        }
    }
}
