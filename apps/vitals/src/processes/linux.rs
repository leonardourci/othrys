use super::Process;
use std::{fs, time::Duration};

pub fn all() -> Vec<Process> {
    fs::read_dir("/proc")
        .into_iter()
        .flatten()
        .filter_map(|entry| one(entry.ok()?.file_name().to_str()?.parse().ok()?))
        .collect()
}

pub fn one(id: u32) -> Option<Process> {
    let system = |name| unsafe { libc::sysconf(name) }.unsigned_abs();
    let (ticks_per_second, page_bytes) =
        (system(libc::_SC_CLK_TCK).max(1), system(libc::_SC_PAGESIZE));
    let stat = fs::read_to_string(format!("/proc/{id}/stat")).ok()?;
    process(id, &stat, ticks_per_second, page_bytes)
}

pub fn written_bytes(id: u32) -> Option<u64> {
    let counts = fs::read_to_string(format!("/proc/{id}/io")).ok()?;
    let line = counts
        .lines()
        .find_map(|line| line.strip_prefix("write_bytes: "))?;
    line.parse().ok()
}

fn process(id: u32, stat: &str, ticks_per_second: u64, page_bytes: u64) -> Option<Process> {
    let (before_name, after_name) = stat.rsplit_once(')')?;
    let (_, name) = before_name.split_once('(')?;
    let fields: Vec<&str> = after_name.split_whitespace().collect();
    let number = |place: usize| fields.get(place)?.parse::<u64>().ok();
    let (user, system) = (number(11)?, number(12)?);
    let (children_user, children_system) = (number(13)?, number(14)?);
    let time = |ticks: u64| Duration::from_millis(ticks * 1000 / ticks_per_second);
    let memory_bytes = number(21)? * page_bytes;
    Some(Process {
        id,
        parent: number(1)?.try_into().ok()?,
        started: number(19)?,
        name: name.to_owned(),
        own: time(user + system),
        ended_children: time(children_user + children_system),
        memory_bytes,
        occupied_bytes: memory_bytes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_with_brackets_does_not_move_the_fields() {
        let stat = "812 ((a) b (c) S 700 812 700 34816 812 4194560 900 1200 0 0 \
                    150 50 900 100 20 0 1 0 5551 10485760 256 18446744073709551615";
        let expected = Process {
            id: 812,
            parent: 700,
            started: 5551,
            name: "(a) b (c".to_owned(),
            own: Duration::from_secs(2),
            ended_children: Duration::from_secs(10),
            memory_bytes: 256 * 4096,
            occupied_bytes: 256 * 4096,
        };
        assert_eq!(process(812, stat, 100, 4096), Some(expected));
    }
}
