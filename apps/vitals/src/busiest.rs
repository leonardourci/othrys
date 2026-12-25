use crate::{
    processes::{Process, Processes},
    reading::rounded,
};
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, time::Duration};

const MOST: usize = 5;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Program {
    pub name: String,
    pub cores: f64,
}

pub fn between(before: &Processes, after: &Processes, passed: Duration) -> Vec<Program> {
    let mut used: HashMap<&str, Duration> = HashMap::new();
    for process in after.iter() {
        *used.entry(&process.name).or_default() +=
            used_with_children_that_ended(process, before, after);
    }
    let cores = |used: Duration| used.as_secs_f64() / passed.as_secs_f64();
    let mut programs: Vec<Program> = used
        .into_iter()
        .map(|(name, used)| Program {
            name: name.to_owned(),
            cores: rounded(cores(used), 1),
        })
        .filter(|program| program.cores > 0.0)
        .collect();
    programs.sort_by(|one, other| {
        let by_cores = other.cores.total_cmp(&one.cores);
        by_cores.then_with(|| one.name.cmp(&other.name))
    });
    programs.truncate(MOST);
    programs
}

fn used_with_children_that_ended(
    process: &Process,
    before: &Processes,
    after: &Processes,
) -> Duration {
    let Some(earlier) = before.same_process_as(process) else {
        return process.cpu();
    };
    let counted_under_their_own_name: Duration = before
        .children_of(process.id)
        .filter(|child| after.same_process_as(child).is_none())
        .map(Process::cpu)
        .sum();
    let ended = process
        .ended_children
        .saturating_sub(earlier.ended_children);
    process.own.saturating_sub(earlier.own) + ended.saturating_sub(counted_under_their_own_name)
}
