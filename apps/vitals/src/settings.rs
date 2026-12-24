use crate::home::Home;
use serde::Deserialize;
use std::{fs, io};

const FILE: &str = "settings.json";

#[derive(Debug, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    pub keep_minutes_days: u32,
    pub busiest_programs: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            keep_minutes_days: 30,
            busiest_programs: true,
        }
    }
}

impl Settings {
    pub fn read(home: &Home) -> io::Result<Self> {
        match fs::read_to_string(home.path(FILE)) {
            Ok(text) => Ok(serde_json::from_str(&text)?),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Self::default()),
            Err(error) => Err(error),
        }
    }
}
