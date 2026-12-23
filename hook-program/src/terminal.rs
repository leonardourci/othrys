use crate::report::made_of;
use crate::set;

const ANCESTORS: usize = 4;

struct Process {
    parent: u32,
    tty: Option<String>,
    name: String,
}

/// The terminal the session runs in, so Othrys can type replies into it.
pub fn facts() -> String {
    let mut facts = Vec::new();
    let mut add = |name: &str, value: Option<String>| {
        let safe = |value: &String| !value.starts_with('-') && made_of(value, "_./:%,@+=-");
        if let Some(value) = value.filter(safe) {
            facts.push(format!(r#""{name}":"{value}""#));
        }
    };

    if let Some((pid, tty)) = harness_terminal() {
        add("tty", Some(tty));
        add("pid", Some(pid.to_string()));
    }
    add("program", set("TERM_PROGRAM"));
    let socket = set("TMUX").and_then(|tmux| tmux.split(',').next().map(str::to_owned));
    add("tmux", socket.filter(|socket| !socket.is_empty()));
    add("tmuxPane", set("TMUX_PANE"));
    add("herdrSession", set("HERDR_SESSION"));
    add("herdrPane", set("HERDR_PANE_ID"));

    if facts.is_empty() {
        return String::new();
    }
    format!(r#""terminal":{{{}}},"#, facts.join(","))
}

/// Stops at the first ancestor that is not a shell: a harness without a terminal must not
/// borrow one from an unrelated process further up.
fn harness_terminal() -> Option<(u32, String)> {
    let mut pid = parent_of_this()?;
    for _ in 0..ANCESTORS {
        let process = process(pid)?;
        let shell = matches!(process.name.as_str(), "sh" | "bash" | "zsh" | "dash")
            || process.name.starts_with('-');
        if !shell {
            return process.tty.map(|tty| (pid, tty));
        }
        if process.parent <= 1 {
            return None;
        }
        pid = process.parent;
    }
    None
}

#[cfg(unix)]
fn parent_of_this() -> Option<u32> {
    Some(std::os::unix::process::parent_id())
}

#[cfg(not(unix))]
fn parent_of_this() -> Option<u32> {
    None
}

#[cfg(target_os = "macos")]
fn process(pid: u32) -> Option<Process> {
    use std::ffi::CStr;
    use std::mem::{size_of, zeroed};

    const NO_DEVICE: u32 = u32::MAX;
    let size = size_of::<libc::proc_bsdinfo>() as i32;
    // SAFETY: proc_bsdinfo is plain data, and the kernel writes at most `size` bytes into it.
    let info = unsafe {
        let mut info: libc::proc_bsdinfo = zeroed();
        let read = libc::proc_pidinfo(
            pid as i32,
            libc::PROC_PIDTBSDINFO,
            0,
            (&raw mut info).cast(),
            size,
        );
        (read == size).then_some(info)
    }?;
    // SAFETY: the kernel ends pbi_comm with a zero byte.
    let name = unsafe { CStr::from_ptr(info.pbi_comm.as_ptr()) };
    let tty = (info.e_tdev != NO_DEVICE).then(|| {
        // SAFETY: this program has one thread, and a name found ends with a zero byte.
        unsafe {
            let name = libc::devname(info.e_tdev as libc::dev_t, libc::S_IFCHR);
            (!name.is_null()).then(|| CStr::from_ptr(name).to_string_lossy().into_owned())
        }
    });
    Some(Process {
        parent: info.pbi_ppid,
        tty: tty.flatten().map(|name| format!("/dev/{name}")),
        name: name.to_string_lossy().into_owned(),
    })
}

#[cfg(target_os = "linux")]
fn process(pid: u32) -> Option<Process> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    // The name sits in parentheses and may hold spaces or parentheses itself.
    let (before, fields) = stat.rsplit_once(") ")?;
    let fields: Vec<&str> = fields.split(' ').collect();
    let device: u32 = fields.get(4)?.parse().ok()?;
    let (major, minor) = (device >> 8 & 0xfff, device & 0xff | device >> 12 & 0xfff00);
    let tty = match major {
        136..=143 => Some(format!("/dev/pts/{}", (major - 136) * 256 + minor)),
        4 if minor < 64 => Some(format!("/dev/tty{minor}")),
        4 => Some(format!("/dev/ttyS{}", minor - 64)),
        _ => None,
    };
    Some(Process {
        parent: fields.get(1)?.parse().ok()?,
        tty,
        name: before.split_once('(')?.1.to_owned(),
    })
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn process(_pid: u32) -> Option<Process> {
    None
}
