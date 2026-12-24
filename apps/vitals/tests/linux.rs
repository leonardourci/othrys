use chrono::TimeDelta;
use othrys_vitals::{
    linux::Sensors,
    reading::{cores, heat, Heat, Unit},
    sample::{Battery, HeatState, Sample},
};
use std::{fs, path::Path};

const LAPTOP_BEFORE: &str = include_str!("recorded/laptop-before.txt");
const LAPTOP_AFTER: &str = include_str!("recorded/laptop-after.txt");
const BETWEEN: TimeDelta = TimeDelta::seconds(10);

fn write(root: &Path, files: &str) {
    let mut whole: Vec<(&str, String)> = Vec::new();
    for line in files.lines() {
        let (path, content) = line.split_once(':').unwrap();
        match whole.iter_mut().find(|(known, _)| *known == path) {
            Some((_, text)) => text.push_str(&format!("{content}\n")),
            None => whole.push((path, format!("{content}\n"))),
        }
    }
    for (path, content) in whole {
        let file = root.join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, content).unwrap();
    }
}

fn samples(before: &str, after: &str) -> [Sample; 2] {
    let root = tempfile::tempdir().unwrap();
    let sensors = Sensors::under(root.path());
    write(root.path(), before);
    let mut first = sensors.sample();
    write(root.path(), after);
    let last = sensors.sample();
    first.at = last.at - BETWEEN;
    [first, last]
}

fn slowed_for(ms: u32) -> [Sample; 2] {
    let after: Vec<String> = LAPTOP_AFTER
        .lines()
        .map(
            |line| match line.split_once("package_throttle_total_time_ms:") {
                Some((core, before)) => {
                    let total = before.parse::<u32>().unwrap() + ms;
                    format!("{core}package_throttle_total_time_ms:{total}")
                }
                None => line.to_owned(),
            },
        )
        .collect();
    samples(LAPTOP_BEFORE, &after.join("\n"))
}

#[test]
fn a_laptop_says_what_it_did_between_two_readings() {
    let samples = samples(LAPTOP_BEFORE, LAPTOP_AFTER);
    let used = cores(&samples, Unit::Threads);
    assert_eq!((used.total, used.in_use), (8, 2.7));
    assert_eq!(used.each, [0.35, 0.29, 0.33, 0.35, 0.32, 0.36, 0.31, 0.39]);
    assert_eq!(
        heat(&samples),
        Heat {
            celsius: Some(79.0),
            limit_celsius: Some(94.0),
            state: Some(HeatState::Normal),
        }
    );
    assert_eq!(
        samples[1].battery,
        Some(Battery {
            percent: 100,
            plugged_in: true,
        })
    );
}

#[test]
fn an_intel_processor_is_hot_after_a_tenth_of_the_time_slowed_down() {
    assert_eq!(heat(&slowed_for(999)).state, Some(HeatState::Normal));
    assert_eq!(heat(&slowed_for(1000)).state, Some(HeatState::Hot));
}

#[test]
fn an_intel_processor_that_stays_at_its_limit_is_hot_before_the_slowdown_is_counted() {
    let at_limit = |files: &str| {
        files
            .replace("hwmon8/temp1_input:80000", "hwmon8/temp1_input:94000")
            .replace("hwmon8/temp1_input:78000", "hwmon8/temp1_input:95000")
    };
    let samples = samples(&at_limit(LAPTOP_BEFORE), &at_limit(LAPTOP_AFTER));
    assert_eq!(heat(&samples).state, Some(HeatState::Hot));
}

#[test]
fn an_amd_processor_shows_degrees_and_no_word() {
    let amd = "sys/class/hwmon/hwmon2/name:k10temp
sys/class/hwmon/hwmon2/temp1_label:Tctl
sys/class/hwmon/hwmon2/temp1_input:88000
sys/class/hwmon/hwmon2/temp2_label:Tdie
sys/class/hwmon/hwmon2/temp2_input:61500";
    let expected = |celsius| Heat {
        celsius: Some(celsius),
        limit_celsius: None,
        state: None,
    };
    assert_eq!(heat(&samples(amd, amd)), expected(61.5));
    let only_control = amd.lines().take(3).collect::<Vec<_>>().join("\n");
    assert_eq!(heat(&samples(&only_control, &only_control)), expected(88.0));
}

#[test]
fn an_arm_processor_is_hot_while_the_system_holds_it_back() {
    let cool = "sys/class/thermal/thermal_zone0/type:gpu-thermal
sys/class/thermal/thermal_zone0/temp:91000
sys/class/thermal/thermal_zone1/type:cpu-thermal
sys/class/thermal/thermal_zone1/temp:79000
sys/class/thermal/thermal_zone1/trip_point_0_type:critical
sys/class/thermal/thermal_zone1/trip_point_0_temp:110000
sys/class/thermal/thermal_zone1/trip_point_1_type:passive
sys/class/thermal/thermal_zone1/trip_point_1_temp:85000
sys/class/thermal/thermal_zone1/trip_point_2_type:passive
sys/class/thermal/thermal_zone1/trip_point_2_temp:80000
sys/class/thermal/cooling_device0/type:cpufreq-cpu0
sys/class/thermal/cooling_device0/cur_state:0";
    let hot = cool.replace("cur_state:0", "cur_state:2");
    let expected = |state| Heat {
        celsius: Some(79.0),
        limit_celsius: Some(80.0),
        state: Some(state),
    };
    assert_eq!(heat(&samples(cool, cool)), expected(HeatState::Normal));
    assert_eq!(heat(&samples(cool, &hot)), expected(HeatState::Hot));
}

#[test]
fn a_virtual_machine_without_sensors_says_so() {
    let samples = samples(
        "proc/stat:cpu0 1 0 1 8 0 0 0 0",
        "proc/stat:cpu0 2 0 2 16 0 0 0 0",
    );
    assert_eq!(cores(&samples, Unit::Cores).in_use, 0.2);
    let heat = heat(&samples);
    assert_eq!((heat.celsius, heat.state), (None, None));
    assert_eq!(heat.to_string(), "not available");
    assert_eq!(samples[1].battery, None);
}

#[test]
fn a_mouse_is_not_the_computers_battery() {
    let supplies = "sys/class/power_supply/AAA/type:Battery
sys/class/power_supply/AAA/scope:Device
sys/class/power_supply/AAA/capacity:12
sys/class/power_supply/AAA/status:Discharging
sys/class/power_supply/BAT1/type:Battery
sys/class/power_supply/BAT1/capacity:64
sys/class/power_supply/BAT1/status:Discharging";
    let battery = samples(supplies, supplies)[1].battery.unwrap();
    assert_eq!(battery.to_string(), "64%, on battery");
}

#[test]
fn an_unknown_battery_status_is_not_reported_as_plugged_in() {
    let supply = "sys/class/power_supply/BAT0/type:Battery
sys/class/power_supply/BAT0/capacity:64
sys/class/power_supply/BAT0/status:Unknown";
    assert_eq!(samples(supply, supply)[1].battery, None);
}

#[test]
fn the_current_thermal_state_does_not_require_an_earlier_state() {
    let before = "sys/class/thermal/thermal_zone0/type:cpu-thermal
sys/class/thermal/thermal_zone0/temp:79000";
    let after = "sys/class/thermal/thermal_zone0/type:cpu-thermal
sys/class/thermal/thermal_zone0/temp:79000
sys/class/thermal/cooling_device0/type:cpufreq-cpu0
sys/class/thermal/cooling_device0/cur_state:2";
    assert_eq!(heat(&samples(before, after)).state, Some(HeatState::Hot));
}

#[test]
fn cooling_state_is_available_when_temperature_is_unavailable() {
    let files = "sys/class/thermal/thermal_zone0/type:cpu-thermal
sys/class/thermal/cooling_device0/type:cpufreq-cpu0
sys/class/thermal/cooling_device0/cur_state:2";
    let reading = heat(&samples(files, files));
    assert_eq!(reading.celsius, None);
    assert_eq!(reading.state, Some(HeatState::Hot));
}
