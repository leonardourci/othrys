#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

#[cfg(target_os = "linux")]
use linux::{all, one, written_bytes};
#[cfg(target_os = "macos")]
use macos::{all, one, written_bytes};
#[cfg(windows)]
use windows::{all, one, written_bytes};

use std::{
    collections::{HashMap, HashSet},
    time::Duration,
};

#[derive(Clone, Debug, PartialEq)]
pub struct Process {
    pub id: u32,
    pub parent: u32,
    /// Tells a process from a later one with the same ID.
    pub started: u64,
    pub name: String,
    pub own: Duration,
    pub ended_children: Duration,
    pub memory_bytes: u64,
    /// A Mac counts compressed memory in full in `memory_bytes`, and small in what the computer uses.
    pub occupied_bytes: u64,
}

impl Process {
    pub fn cpu(&self) -> Duration {
        self.own + self.ended_children
    }
}

pub struct Used {
    pub cpu: Duration,
    pub memory_bytes: u64,
    pub written_bytes: Option<u64>,
}

pub fn used_by(id: u32) -> Option<Used> {
    let process = one(id)?;
    Some(Used {
        cpu: process.own,
        memory_bytes: process.memory_bytes,
        written_bytes: written_bytes(id),
    })
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Tree {
    pub started: u64,
    pub cpu: Duration,
    pub memory_bytes: u64,
    pub occupied_bytes: u64,
}

#[derive(Default)]
pub struct Processes {
    by_id: HashMap<u32, Process>,
    children: HashMap<u32, Vec<u32>>,
}

impl Processes {
    pub fn now() -> Self {
        Self::of(all())
    }

    pub fn of(all: Vec<Process>) -> Self {
        let mut processes = Self::default();
        for process in all {
            let siblings = processes.children.entry(process.parent).or_default();
            siblings.push(process.id);
            processes.by_id.insert(process.id, process);
        }
        processes
    }

    pub fn iter(&self) -> impl Iterator<Item = &Process> {
        self.by_id.values()
    }

    pub fn same_process_as(&self, process: &Process) -> Option<&Process> {
        let found = self.by_id.get(&process.id)?;
        (found.started == process.started).then_some(found)
    }

    fn children_of(&self, id: u32) -> impl Iterator<Item = &Process> {
        let children = self.children.get(&id).into_iter().flatten();
        children.filter_map(|child| self.by_id.get(child))
    }

    pub fn cpu_of_ended_below(&self, root: u32, later: &Self) -> Duration {
        let mut cpu = Duration::ZERO;
        let mut seen = HashSet::from([root]);
        let mut waiting = vec![root];
        while let Some(id) = waiting.pop() {
            for child in self.children_of(id) {
                let ended = later.same_process_as(child).is_none();
                if ended && seen.insert(child.id) {
                    cpu += child.cpu();
                    waiting.push(child.id);
                }
            }
        }
        cpu
    }

    pub fn tree(&self, root: u32) -> Option<Tree> {
        let mut tree = Tree {
            started: self.by_id.get(&root)?.started,
            cpu: Duration::ZERO,
            memory_bytes: 0,
            occupied_bytes: 0,
        };
        let mut seen = HashSet::new();
        let mut waiting = vec![root];
        while let Some(id) = waiting.pop() {
            let Some(process) = self.by_id.get(&id).filter(|_| seen.insert(id)) else {
                continue;
            };
            tree.cpu += process.cpu();
            tree.memory_bytes += process.memory_bytes;
            tree.occupied_bytes += process.occupied_bytes;
            waiting.extend(self.children.get(&id).into_iter().flatten());
        }
        Some(tree)
    }
}
