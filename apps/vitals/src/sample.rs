use serde::Serialize;
use std::time::Instant;

/// What a computer's own counters and sensors say at one moment.
#[derive(Debug)]
pub struct Sample {
    pub taken: Instant,
    pub cores: Vec<CoreTimes>,
    pub heat: HeatSample,
    pub battery: Option<Battery>,
}

/// Time a core has spent since the computer started, in the system's own unit.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CoreTimes {
    pub busy: u64,
    pub total: u64,
}

#[derive(Debug, Default)]
pub struct HeatSample {
    /// The hottest processor sensor.
    pub celsius: Option<f64>,
    /// Where the processor starts slowing itself down, when the computer says so.
    pub limit_celsius: Option<f64>,
    pub signal: Option<HeatSignal>,
}

/// How a computer says that it is hot. Never a number of ours.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum HeatSignal {
    State(HeatState),
    /// Milliseconds spent slowed down by heat since the computer started.
    SlowedMs(u64),
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum HeatState {
    Normal,
    Warm,
    Hot,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Battery {
    pub percent: u8,
    pub plugged_in: bool,
}
