#![deny(clippy::print_stdout, clippy::print_stderr)]

pub mod busiest;
pub mod client;
pub mod disk;
pub mod history;
pub mod home;
pub mod install;
pub mod line;
pub mod linux;
pub mod log;
pub mod login;
#[cfg(target_os = "macos")]
pub mod macos;
pub mod name;
pub mod own_use;
pub mod points;
pub mod processes;
pub mod reading;
pub mod run_command;
pub mod runs;
pub mod sample;
pub mod serve;
pub mod settings;
pub mod share;
#[cfg(target_os = "macos")]
pub mod smc;
pub mod table;
pub mod watch;
pub mod when;
#[cfg(windows)]
pub mod windows;

use home::Home;
#[cfg(target_os = "linux")]
use linux::Sensors;
#[cfg(target_os = "macos")]
use macos::Sensors;
use reading::Reading;
use sample::Sample;
use std::{thread, time::Duration};
#[cfg(windows)]
use windows::Sensors;

const CORE_SAMPLE_INTERVAL: Duration = Duration::from_secs(1);

fn two_samples(sensors: &Sensors) -> [Sample; 2] {
    let before = sensors.sample();
    thread::sleep(CORE_SAMPLE_INTERVAL);
    [before, sensors.sample()]
}

pub fn now(home: &Home) -> Reading {
    Reading::of(&two_samples(&Sensors::open()), home)
}
