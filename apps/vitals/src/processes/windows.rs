use super::Process;
use std::time::Duration;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

pub fn all() -> Vec<Process> {
    look(ProcessesToUpdate::All, time_and_memory(), described)
}

pub fn one(id: u32) -> Option<Process> {
    let only = [Pid::from_u32(id)];
    look(ProcessesToUpdate::Some(&only), time_and_memory(), described).pop()
}

pub fn written_bytes(id: u32) -> Option<u64> {
    let only = [Pid::from_u32(id)];
    let disk = ProcessRefreshKind::nothing().with_disk_usage();
    let written = |process: &sysinfo::Process| process.disk_usage().total_written_bytes;
    look(ProcessesToUpdate::Some(&only), disk, written).pop()
}

fn time_and_memory() -> ProcessRefreshKind {
    ProcessRefreshKind::nothing().with_cpu().with_memory()
}

fn look<Found>(
    which: ProcessesToUpdate<'_>,
    only_what_is_used: ProcessRefreshKind,
    found: impl Fn(&sysinfo::Process) -> Found,
) -> Vec<Found> {
    let Ok(mut system) = System::new() else {
        return Vec::new();
    };
    system.refresh_processes_specifics(which, true, only_what_is_used);
    system.processes().values().map(found).collect()
}

fn described(process: &sysinfo::Process) -> Process {
    Process {
        id: process.pid().as_u32(),
        parent: process.parent().map_or(0, |parent| parent.as_u32()),
        started: process.start_time(),
        name: process.name().to_string_lossy().into_owned(),
        own: Duration::from_millis(process.accumulated_cpu_time()),
        ended_children: Duration::ZERO,
        memory_bytes: process.memory(),
        occupied_bytes: process.memory(),
    }
}
