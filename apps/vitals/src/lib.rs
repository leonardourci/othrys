pub mod linux;
#[cfg(target_os = "macos")]
pub mod macos;
pub mod reading;
pub mod sample;
#[cfg(target_os = "macos")]
pub mod smc;

#[cfg(target_os = "linux")]
use linux::Sensors;
#[cfg(target_os = "macos")]
use macos::Sensors;
use reading::Reading;
use std::{thread, time::Duration};

const CORE_SAMPLE_INTERVAL: Duration = Duration::from_secs(1);

pub fn now() -> Reading {
    let sensors = Sensors::open();
    let before = sensors.sample();
    thread::sleep(CORE_SAMPLE_INTERVAL);
    Reading::of(&[before, sensors.sample()])
}
