use super::Process;
use std::time::Duration;
use sysinfo::{ProcessesToUpdate, System};

/// Windows does not add up the time of children that are gone.
pub fn all() -> Vec<Process> {
    let Ok(mut system) = System::new() else {
        return Vec::new();
    };
    system.refresh_processes(ProcessesToUpdate::All, true);
    let processes = system.processes().values();
    processes
        .map(|process| Process {
            id: process.pid().as_u32(),
            parent: process.parent().map_or(0, |parent| parent.as_u32()),
            started: process.start_time(),
            name: process.name().to_string_lossy().into_owned(),
            own: Duration::from_millis(process.accumulated_cpu_time()),
            children: Duration::ZERO,
            memory_bytes: process.memory(),
        })
        .collect()
}
