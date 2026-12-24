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

/// Core use is measured between two moments, so one reading takes this long.
const WINDOW: Duration = Duration::from_secs(1);

pub fn now() -> Reading {
    let sensors = Sensors::open();
    let before = sensors.sample();
    thread::sleep(WINDOW);
    Reading::of(&[before, sensors.sample()])
}
