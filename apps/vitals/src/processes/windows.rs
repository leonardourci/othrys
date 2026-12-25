use super::Process;
use std::time::Duration;
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};

pub fn all() -> Vec<Process> {
    let Ok(mut system) = System::new() else {
        return Vec::new();
    };
    let only_what_is_used = ProcessRefreshKind::nothing().with_cpu().with_memory();
    system.refresh_processes_specifics(ProcessesToUpdate::All, true, only_what_is_used);
    let processes = system.processes().values();
    processes
        .map(|process| Process {
            id: process.pid().as_u32(),
            parent: process.parent().map_or(0, |parent| parent.as_u32()),
            started: process.start_time(),
            name: process.name().to_string_lossy().into_owned(),
            own: Duration::from_millis(process.accumulated_cpu_time()),
            ended_children: Duration::ZERO,
            memory_bytes: process.memory(),
            occupied_bytes: process.memory(),
        })
        .collect()
}
