use crate::{
    disk, history,
    home::Home,
    name::{names, Names},
    own_use::OwnUse,
    sample::{Battery, CoreTimes, HeatSignal, HeatState, Sample},
};
use chrono::{DateTime, SubsecRound, Utc};
use serde::{Deserialize, Serialize};
use std::{fmt, path::PathBuf};
use sysinfo::{Disks, System};

const HOT_SHARE: f64 = 0.1;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reading {
    pub version: &'static str,
    pub at: DateTime<Utc>,
    pub name: Option<String>,
    pub computer: Option<String>,
    pub system: Option<String>,
    pub cores: Cores,
    pub heat: HeatNow,
    pub memory: Option<Space>,
    pub disk: Option<DiskNow>,
    pub battery: Option<Battery>,
    #[serde(rename = "self")]
    pub own_use: Option<OwnUse>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cores {
    pub total: usize,
    pub in_use: f64,
    pub unit: Unit,
    pub each: Vec<f64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Unit {
    Cores,
    Threads,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Heat {
    pub celsius: Option<f64>,
    pub limit_celsius: Option<f64>,
    pub state: Option<HeatState>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeatNow {
    #[serde(flatten)]
    pub heat: Heat,
    pub hot_since: Option<DateTime<Utc>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskNow {
    #[serde(flatten)]
    pub space: Space,
    pub nearly_full_since: Option<DateTime<Utc>>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Space {
    pub total_bytes: u64,
    pub used_bytes: u64,
}

impl Reading {
    pub fn of(samples: &[Sample], home: &Home) -> Self {
        let at = Utc::now().trunc_subsecs(0);
        let Names { name, computer } = names(home);
        let latest = &samples[samples.len().saturating_sub(2)..];
        let heat = heat(samples);
        let is_hot = heat.state == Some(HeatState::Hot);
        Self {
            version: env!("CARGO_PKG_VERSION"),
            at,
            name,
            computer,
            system: System::long_os_version().ok(),
            cores: cores(latest, unit(latest)),
            heat: HeatNow {
                hot_since: is_hot.then(|| history::hot_since(home, at)),
                heat,
            },
            memory: memory(),
            disk: home_disk().map(|space| DiskNow::of(home, at, space)),
            battery: samples.last().and_then(|sample| sample.battery),
            own_use: None,
        }
    }
}

pub fn cores(samples: &[Sample], unit: Unit) -> Cores {
    let each: Vec<f64> = match samples {
        [before, .., after] => before
            .cores
            .iter()
            .zip(&after.cores)
            .map(|(before, after)| share_used(before, after))
            .collect(),
        _ => Vec::new(),
    };
    Cores {
        total: each.len(),
        in_use: rounded(each.iter().sum(), 1),
        unit,
        each: each.into_iter().map(|share| rounded(share, 2)).collect(),
    }
}

pub fn heat(samples: &[Sample]) -> Heat {
    let degrees: Vec<f64> = samples
        .iter()
        .filter_map(|sample| sample.heat.celsius)
        .collect();
    let celsius = (!degrees.is_empty()).then(|| degrees.iter().sum::<f64>() / degrees.len() as f64);
    let limit_celsius = samples.last().and_then(|sample| sample.heat.limit_celsius);
    Heat {
        celsius: celsius.map(|celsius| rounded(celsius, 1)),
        limit_celsius,
        state: state(samples, celsius, limit_celsius),
    }
}

fn state(samples: &[Sample], celsius: Option<f64>, limit: Option<f64>) -> Option<HeatState> {
    let (first, last) = (samples.first()?, samples.last()?);
    if let Some(HeatSignal::State(state)) = last.heat.signal {
        return Some(state);
    }
    let (before, after) = match (first.heat.signal?, last.heat.signal?) {
        (HeatSignal::SlowedMs(before), HeatSignal::SlowedMs(after)) => (before, after),
        _ => return None,
    };
    let window = (last.at - first.at).num_milliseconds() as f64;
    let slowed = after.saturating_sub(before) as f64;
    // Linux counts a slowdown only when it ends; one that goes on stays at the limit.
    let at_limit = celsius
        .zip(limit)
        .is_some_and(|(celsius, limit)| celsius >= limit);
    Some(if at_limit || slowed >= window * HOT_SHARE {
        HeatState::Hot
    } else {
        HeatState::Normal
    })
}

fn share_used(before: &CoreTimes, after: &CoreTimes) -> f64 {
    let total = after.total.saturating_sub(before.total);
    let busy = after.busy.saturating_sub(before.busy);
    if total == 0 {
        return 0.0;
    }
    (busy as f64 / total as f64).min(1.0)
}

fn unit(samples: &[Sample]) -> Unit {
    let counted = samples.last().map_or(0, |sample| sample.cores.len());
    match System::physical_core_count() {
        Ok(cores) if cores < counted => Unit::Threads,
        _ => Unit::Cores,
    }
}

pub fn memory() -> Option<Space> {
    let mut system = System::new().ok()?;
    system.refresh_memory();
    Some(Space {
        total_bytes: system.total_memory(),
        used_bytes: system.used_memory(),
    })
}

pub fn home_disk() -> Option<Space> {
    let home = home_folder_to_match_mounts()?;
    let disks = Disks::new_with_refreshed_list().ok()?;
    let disk = disks
        .iter()
        .filter(|disk| home.starts_with(disk.mount_point()))
        .max_by_key(|disk| disk.mount_point().components().count())?;
    Some(Space {
        total_bytes: disk.total_space(),
        used_bytes: disk.total_space().saturating_sub(disk.available_space()),
    })
}

fn home_folder_to_match_mounts() -> Option<PathBuf> {
    let home = std::env::home_dir()?;
    if cfg!(windows) {
        return Some(home);
    }
    home.canonicalize().ok()
}

pub fn rounded(value: f64, digits: i32) -> f64 {
    let scale = 10_f64.powi(digits);
    (value * scale).round() / scale
}

impl fmt::Display for Reading {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        if let Some(name) = &self.name {
            writeln!(out, "{name}")?;
        }
        let unit = match self.cores.unit {
            Unit::Cores => "Cores",
            Unit::Threads => "Threads",
        };
        let Cores { in_use, total, .. } = self.cores;
        writeln!(out, "{unit:<8} {in_use:.0} of {total} in use")?;
        writeln!(out, "Heat     {}", self.heat.heat)?;
        if let Some(memory) = &self.memory {
            writeln!(out, "Memory   {}", memory.in_use(1024))?;
        }
        if let Some(disk) = &self.disk {
            let warning = disk.nearly_full_since.map_or("", |_| ", nearly full");
            writeln!(out, "Disk     {}{warning}", disk.space.in_use(1000))?;
        }
        if let Some(battery) = &self.battery {
            writeln!(out, "Battery  {battery}")?;
        }
        if let Some(own_use) = &self.own_use {
            writeln!(out, "Vitals   {own_use}")?;
        }
        Ok(())
    }
}

impl fmt::Display for Heat {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        let state = self.state.map(|state| match state {
            HeatState::Normal => "normal",
            HeatState::Warm => "warm",
            HeatState::Hot => "hot",
        });
        match (self.celsius, state) {
            (Some(celsius), Some(state)) => write!(out, "{celsius:.0} °C, {state}"),
            (Some(celsius), None) => write!(out, "{celsius:.0} °C"),
            (None, Some(state)) => write!(out, "{state}"),
            (None, None) => write!(out, "not available"),
        }
    }
}

impl DiskNow {
    pub fn of(home: &Home, at: DateTime<Utc>, space: Space) -> Self {
        Self {
            space,
            nearly_full_since: disk::nearly_full_since(home, at, space),
        }
    }
}

impl Space {
    fn in_use(&self, thousand: u64) -> String {
        let gigabyte = thousand.pow(3) as f64;
        format!(
            "{:.0} of {:.0} GB in use",
            self.used_bytes as f64 / gigabyte,
            self.total_bytes as f64 / gigabyte
        )
    }
}

impl fmt::Display for Battery {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        let power = if self.plugged_in {
            "plugged in"
        } else {
            "on battery"
        };
        write!(out, "{}%, {power}", self.percent)
    }
}
