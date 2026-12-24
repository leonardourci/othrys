use crate::{
    home::{self, Home},
    log::Line,
};
use serde::Serialize;
use std::{fmt, fs, io};
use sysinfo::System;

const FILE: &str = "name";
pub const LONGEST: usize = 60;

#[derive(Debug)]
pub enum Refusal {
    TooLong,
    MoreThanOneLine,
    NotSaved(io::Error),
}

#[derive(Serialize)]
pub struct Names {
    pub name: Option<String>,
    pub computer: Option<String>,
}

pub fn names(home: &Home) -> Names {
    let computer = System::host_name()
        .ok()
        .map(|name| name.trim_end_matches(".local").to_owned());
    Names {
        name: saved(home).or_else(|| computer.clone()),
        computer,
    }
}

fn saved(home: &Home) -> Option<String> {
    let name = fs::read_to_string(home.path(FILE)).ok()?;
    clean(name.trim()).ok().flatten()
}

pub fn save(home: &Home, name: &str) -> Result<(), Refusal> {
    let name = clean(name)?;
    let saved = match &name {
        Some(name) => home.replace(FILE, name),
        None => home::remove(&home.path(FILE)),
    };
    let action = if name.is_some() { "set" } else { "reset" };
    if let Err(error) = saved {
        Line::error("vitals.rename", &error)
            .action(action)
            .write(home);
        return Err(Refusal::NotSaved(error));
    }
    Line::info("vitals.rename").action(action).write(home);
    Ok(())
}

fn clean(name: &str) -> Result<Option<String>, Refusal> {
    if name.chars().any(breaks_the_line) {
        return Err(Refusal::MoreThanOneLine);
    }
    let name = name.trim();
    if name.chars().count() > LONGEST {
        return Err(Refusal::TooLong);
    }
    Ok((!name.is_empty()).then(|| name.to_owned()))
}

fn breaks_the_line(letter: char) -> bool {
    letter.is_control() || matches!(letter, '\u{2028}' | '\u{2029}')
}

impl std::error::Error for Refusal {}

impl fmt::Display for Refusal {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::TooLong => write!(out, "A name has at most {LONGEST} characters."),
            Self::MoreThanOneLine => write!(out, "A name is one line of text."),
            Self::NotSaved(error) => write!(out, "The name could not be saved: {error}"),
        }
    }
}
