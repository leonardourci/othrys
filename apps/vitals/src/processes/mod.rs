#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

#[cfg(target_os = "linux")]
use linux::all;
#[cfg(target_os = "macos")]
use macos::all;
#[cfg(windows)]
use windows::all;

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
    /// Its own processor time and that of the children it has already waited for.
    pub cpu: Duration,
    pub memory_bytes: u64,
    /// A Mac counts compressed memory in full in `memory_bytes`, and small in what the computer uses.
    pub occupied_bytes: u64,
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
            tree.cpu += process.cpu;
            tree.memory_bytes += process.memory_bytes;
            tree.occupied_bytes += process.occupied_bytes;
            waiting.extend(self.children.get(&id).into_iter().flatten());
        }
        Some(tree)
    }
}
