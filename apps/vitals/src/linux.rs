use crate::sample::{Battery, CoreTimes, HeatSample, HeatSignal, HeatState, Sample};
use std::{
    cmp::Ordering,
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    time::Instant,
};

const HWMON: &str = "sys/class/hwmon";
const THERMAL: &str = "sys/class/thermal";
const POWER: &str = "sys/class/power_supply";
const CPUS: &str = "sys/devices/system/cpu";

pub struct Sensors {
    root: PathBuf,
}

impl Sensors {
    pub fn open() -> Self {
        Self::under("/")
    }

    pub fn under(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    pub fn sample(&self) -> Sample {
        Sample {
            taken: Instant::now(),
            cores: self.cores(),
            heat: self
                .intel()
                .or_else(|| self.amd())
                .or_else(|| self.thermal_zone())
                .unwrap_or_default(),
            battery: self.battery(),
        }
    }

    fn cores(&self) -> Vec<CoreTimes> {
        text(&self.root.join("proc/stat"))
            .unwrap_or_default()
            .lines()
            .filter(|line| line.starts_with("cpu") && !line.starts_with("cpu "))
            .map(core_times)
            .collect()
    }

    fn intel(&self) -> Option<HeatSample> {
        let sensor = self.hottest("coretemp", |label| label.starts_with("Package id"))?;
        let limit = sensor
            .limit
            .map(|limit| limit - self.tcc_offset().unwrap_or(0.0));
        Some(HeatSample {
            celsius: Some(sensor.celsius),
            limit_celsius: limit,
            signal: self.slowed_ms().map(HeatSignal::SlowedMs),
        })
    }

    fn amd(&self) -> Option<HeatSample> {
        let sensor = self
            .hottest("k10temp", |label| label == "Tdie")
            .or_else(|| self.hottest("k10temp", |label| label == "Tctl"))?;
        Some(HeatSample {
            celsius: Some(sensor.celsius),
            ..HeatSample::default()
        })
    }

    fn thermal_zone(&self) -> Option<HeatSample> {
        let zones = self.thermal("thermal_zone", |name| {
            name.to_lowercase().starts_with("cpu")
        });
        let sensors = zones.iter().filter_map(|zone| {
            Some(Sensor {
                celsius: degrees(&zone.join("temp"))?,
                limit: passive_trip(zone),
            })
        });
        let sensor = sensors.max_by(Sensor::compare);
        let signal = self.cooling().map(HeatSignal::State);
        if sensor.is_none() && signal.is_none() {
            return None;
        }
        Some(HeatSample {
            celsius: sensor.as_ref().map(|sensor| sensor.celsius),
            limit_celsius: sensor.and_then(|sensor| sensor.limit),
            signal,
        })
    }

    fn hottest(&self, chip: &str, wanted: impl Fn(&str) -> bool) -> Option<Sensor> {
        entries(&self.root.join(HWMON))
            .into_iter()
            .filter(|folder| text(&folder.join("name")).as_deref() == Some(chip))
            .flat_map(|folder| entries(&folder))
            .filter_map(|file| {
                let name = file.file_name()?.to_str()?.strip_suffix("_label")?;
                if !wanted(&text(&file)?) {
                    return None;
                }
                Some(Sensor {
                    celsius: degrees(&file.with_file_name(format!("{name}_input")))?,
                    limit: degrees(&file.with_file_name(format!("{name}_crit"))),
                })
            })
            .max_by(Sensor::compare)
    }

    // Intel's setting that makes the processor slow down this many degrees earlier.
    fn tcc_offset(&self) -> Option<f64> {
        let devices = self.thermal("cooling_device", |name| name == "TCC Offset");
        number(&devices.first()?.join("cur_state")).map(|offset| offset as f64)
    }

    // Every core repeats its processor's count.
    fn slowed_ms(&self) -> Option<u64> {
        let mut by_processor = BTreeMap::new();
        for cpu in entries(&self.root.join(CPUS)) {
            let processor = number(&cpu.join("topology/physical_package_id"));
            let slowed = number(&cpu.join("thermal_throttle/package_throttle_total_time_ms"));
            if let (Some(processor), Some(slowed)) = (processor, slowed) {
                by_processor
                    .entry(processor)
                    .or_insert(slowed.unsigned_abs());
            }
        }
        (!by_processor.is_empty()).then(|| by_processor.values().sum())
    }

    fn cooling(&self) -> Option<HeatState> {
        let devices = self.thermal("cooling_device", |name| name.contains("cpufreq"));
        let held_back = devices
            .iter()
            .filter_map(|device| number(&device.join("cur_state")))
            .max()?;
        Some(if held_back > 0 {
            HeatState::Hot
        } else {
            HeatState::Normal
        })
    }

    fn thermal(&self, kind: &str, wanted: impl Fn(&str) -> bool) -> Vec<PathBuf> {
        entries(&self.root.join(THERMAL))
            .into_iter()
            .filter(|folder| {
                folder
                    .file_name()
                    .is_some_and(|name| name.to_string_lossy().starts_with(kind))
            })
            .filter(|folder| text(&folder.join("type")).is_some_and(|name| wanted(&name)))
            .collect()
    }

    fn battery(&self) -> Option<Battery> {
        entries(&self.root.join(POWER))
            .into_iter()
            .filter(|supply| text(&supply.join("type")).as_deref() == Some("Battery"))
            .filter(|supply| text(&supply.join("scope")).as_deref() != Some("Device"))
            .find_map(|supply| {
                let percent = number(&supply.join("capacity"))?;
                let status = text(&supply.join("status"))?;
                let plugged_in = match status.as_str() {
                    "Charging" | "Full" | "Not charging" => true,
                    "Discharging" => false,
                    _ => return None,
                };
                Some(Battery {
                    percent: percent.clamp(0, 100) as u8,
                    plugged_in,
                })
            })
    }
}

struct Sensor {
    celsius: f64,
    limit: Option<f64>,
}

impl Sensor {
    fn compare(&self, other: &Self) -> Ordering {
        self.celsius.total_cmp(&other.celsius)
    }
}

fn core_times(line: &str) -> CoreTimes {
    let times: Vec<u64> = line
        .split_whitespace()
        .skip(1)
        .take(8)
        .filter_map(|time| time.parse().ok())
        .collect();
    let total = times.iter().sum();
    let idle: u64 = times.iter().skip(3).take(2).sum();
    CoreTimes {
        busy: total - idle,
        total,
    }
}

fn passive_trip(zone: &Path) -> Option<f64> {
    entries(zone)
        .into_iter()
        .filter_map(|file| {
            let name = file.file_name()?.to_str()?.strip_suffix("_type")?;
            if text(&file)? != "passive" {
                return None;
            }
            degrees(&file.with_file_name(format!("{name}_temp")))
        })
        .min_by(f64::total_cmp)
}

fn degrees(file: &Path) -> Option<f64> {
    number(file)
        .filter(|thousandths| *thousandths > 0)
        .map(|thousandths| thousandths as f64 / 1000.0)
}

fn number(file: &Path) -> Option<i64> {
    text(file)?.parse().ok()
}

fn text(file: &Path) -> Option<String> {
    fs::read_to_string(file)
        .ok()
        .map(|text| text.trim().to_owned())
}

fn entries(folder: &Path) -> Vec<PathBuf> {
    let mut paths: Vec<PathBuf> = fs::read_dir(folder)
        .into_iter()
        .flatten()
        .filter_map(|entry| Some(entry.ok()?.path()))
        .collect();
    paths.sort();
    paths
}
