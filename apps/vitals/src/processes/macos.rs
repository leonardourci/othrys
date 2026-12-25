use super::Process;
use std::{mem, ptr, time::Duration};

pub fn all() -> Vec<Process> {
    let mut ticks = TicksToNanoseconds {
        numerator: 1,
        denominator: 1,
    };
    unsafe { mach_timebase_info(&mut ticks) };
    ids()
        .into_iter()
        .filter_map(|id| process(id, ticks))
        .collect()
}

#[repr(C)]
#[derive(Clone, Copy)]
struct TicksToNanoseconds {
    numerator: u32,
    denominator: u32,
}

unsafe extern "C" {
    fn mach_timebase_info(ticks: *mut TicksToNanoseconds) -> libc::c_int;
}

fn ids() -> Vec<libc::pid_t> {
    let count = unsafe { libc::proc_listallpids(ptr::null_mut(), 0) }.max(0) as usize;
    let mut ids: Vec<libc::pid_t> = vec![0; count + 64];
    let bytes = mem::size_of_val(ids.as_slice()) as libc::c_int;
    let found = unsafe { libc::proc_listallpids(ids.as_mut_ptr().cast(), bytes) };
    ids.truncate(found.max(0) as usize);
    ids
}

fn process(id: libc::pid_t, ticks: TicksToNanoseconds) -> Option<Process> {
    let mut about: libc::proc_bsdinfo = unsafe { mem::zeroed() };
    let size = size_of::<libc::proc_bsdinfo>() as libc::c_int;
    let kind = libc::PROC_PIDTBSDINFO;
    let written =
        unsafe { libc::proc_pidinfo(id, kind, 0, ptr::from_mut(&mut about).cast(), size) };
    if written != size {
        return None;
    }
    let mut used: libc::rusage_info_v2 = unsafe { mem::zeroed() };
    let into = ptr::from_mut(&mut used).cast();
    if unsafe { libc::proc_pid_rusage(id, libc::RUSAGE_INFO_V2, into) } != 0 {
        return None;
    }
    let own = used.ri_user_time + used.ri_system_time;
    let children = used.ri_child_user_time + used.ri_child_system_time;
    let nanoseconds = u128::from(own + children) * u128::from(ticks.numerator)
        / u128::from(ticks.denominator.max(1));
    Some(Process {
        id: id.unsigned_abs(),
        parent: about.pbi_ppid,
        started: about.pbi_start_tvsec * 1_000_000 + about.pbi_start_tvusec,
        cpu: Duration::from_nanos(nanoseconds as u64),
        memory_bytes: used.ri_phys_footprint,
        occupied_bytes: used.ri_resident_size.min(used.ri_phys_footprint),
    })
}
