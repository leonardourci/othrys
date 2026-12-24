use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug)]
pub struct Sample {
    pub at: DateTime<Utc>,
    pub cores: Vec<CoreTimes>,
    pub heat: HeatSample,
    pub battery: Option<Battery>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CoreTimes {
    pub busy: u64,
    pub total: u64,
}

#[derive(Clone, Debug, Default)]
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

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum HeatState {
    Normal,
    Warm,
    Hot,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Battery {
    pub percent: u8,
    pub plugged_in: bool,
}
