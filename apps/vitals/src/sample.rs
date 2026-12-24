use serde::Serialize;
use std::time::Instant;

#[derive(Debug)]
pub struct Sample {
    pub taken: Instant,
    pub cores: Vec<CoreTimes>,
    pub heat: HeatSample,
    pub battery: Option<Battery>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CoreTimes {
    pub busy: u64,
    pub total: u64,
}

#[derive(Debug, Default)]
pub struct HeatSample {
    pub celsius: Option<f64>,
    pub limit_celsius: Option<f64>,
    pub signal: Option<HeatSignal>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum HeatSignal {
    State(HeatState),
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
