use crate::{
    processes::{Process, Processes},
    reading::rounded,
};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, time::Duration};

const MOST: usize = 5;
const QUIET: f64 = 0.05;

/// A program by its name only, never with arguments or a path.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Program {
    pub name: String,
    pub cores: f64,
}

pub fn between(before: &Processes, after: &Processes, passed: Duration) -> Vec<Program> {
    let mut used: HashMap<&str, Duration> = HashMap::new();
    for process in after.iter() {
        *used.entry(&process.name).or_default() += used_since(process, before, after);
    }
    let cores = |used: Duration| used.as_secs_f64() / passed.as_secs_f64();
    let mut programs: Vec<Program> = used
        .into_iter()
        .map(|(name, used)| Program {
            name: name.to_owned(),
            cores: rounded(cores(used), 1),
        })
        .filter(|program| program.cores >= QUIET)
        .collect();
    programs.sort_by(|one, other| {
        let by_cores = other.cores.total_cmp(&one.cores);
        by_cores.then_with(|| one.name.cmp(&other.name))
    });
    programs.truncate(MOST);
    programs
}

/// Children that came and went between two looks count for the program that started them.
fn used_since(process: &Process, before: &Processes, after: &Processes) -> Duration {
    let earlier = before.same(process);
    let own = earlier.map_or(Duration::ZERO, |earlier| earlier.own);
    let children = earlier.map_or(Duration::ZERO, |earlier| earlier.children);
    let counted_under_their_own_name: Duration = before
        .children_of(process.id)
        .filter(|child| after.same(child).is_none())
        .map(Process::cpu)
        .sum();
    let ended = process.children.saturating_sub(children);
    process.own.saturating_sub(own) + ended.saturating_sub(counted_under_their_own_name)
}
