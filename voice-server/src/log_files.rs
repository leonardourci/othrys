use std::{
    env, fs,
    io::{self, Write},
    path::PathBuf,
    time::{Duration, SystemTime},
};

const DAY: Duration = Duration::from_secs(24 * 60 * 60);
const KEPT_DAYS: u32 = 7;
const MAX_BYTES: u64 = 2 * 1024 * 1024;
const MAX_BYTES_WITH_FAILURES: u64 = 4 * 1024 * 1024;

/// The log of a program that runs without Othrys: one file per UTC day.
pub struct LogFiles {
    folder: PathBuf,
}

impl LogFiles {
    pub fn new(folder: PathBuf) -> Self {
        Self { folder }
    }

    pub fn standard() -> Option<Self> {
        let home = env::var_os("HOME").or_else(|| env::var_os("USERPROFILE"))?;
        Some(Self::new(
            PathBuf::from(home).join(".othrys-voice-server/logs"),
        ))
    }

    /// Adds a line to its day's file. A full file still takes warnings and errors.
    pub fn append(&self, at: SystemTime, level: &str, line: &str) -> io::Result<()> {
        let path = self.folder.join(file_name(at));
        if !path.exists() {
            self.start_day(at)?;
        }
        let limit = if level == "info" {
            MAX_BYTES
        } else {
            MAX_BYTES_WITH_FAILURES
        };
        let mut options = fs::OpenOptions::new();
        options.create(true).append(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut file = options.open(path)?;
        if file.metadata()?.len() + line.len() as u64 >= limit {
            return Ok(());
        }
        file.write_all(format!("{line}\n").as_bytes())
    }

    /// Writes out every line there is, oldest first.
    pub fn print(&self, output: &mut impl Write) -> io::Result<()> {
        for name in self.names() {
            io::copy(&mut fs::File::open(self.folder.join(name))?, output)?;
        }
        Ok(())
    }

    fn start_day(&self, at: SystemTime) -> io::Result<()> {
        fs::create_dir_all(&self.folder)?;
        let oldest = file_name(at - DAY * (KEPT_DAYS - 1));
        for name in self.names().into_iter().filter(|name| *name < oldest) {
            let _ = fs::remove_file(self.folder.join(name));
        }
        Ok(())
    }

    fn names(&self) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(&self.folder)
            .into_iter()
            .flatten()
            .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
            .filter(|name| is_a_day(name))
            .collect();
        names.sort();
        names
    }
}

fn file_name(at: SystemTime) -> String {
    let at = humantime::format_rfc3339_seconds(at).to_string();
    format!("{}.jsonl", &at[..10])
}

fn is_a_day(name: &str) -> bool {
    name.strip_suffix(".jsonl")
        .is_some_and(|day| humantime::parse_rfc3339(&format!("{day}T00:00:00Z")).is_ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn noon(day: &str) -> SystemTime {
        humantime::parse_rfc3339(&format!("{day}T12:00:00Z")).unwrap()
    }

    fn printed(log: &LogFiles) -> String {
        let mut output = Vec::new();
        log.print(&mut output).unwrap();
        String::from_utf8(output).unwrap()
    }

    #[test]
    fn a_week_is_kept_and_a_new_day_deletes_what_is_older() {
        let home = tempfile::tempdir().unwrap();
        let folder = home.path().join("logs");
        let log = LogFiles::new(folder.clone());
        assert_eq!(printed(&log), "");
        for day in ["2026-12-25", "2026-12-24", "2026-12-26"] {
            log.append(noon(day), "info", day).unwrap();
        }
        fs::write(folder.join("notes.jsonl"), "mine").unwrap();
        assert_eq!(printed(&log), "2026-12-24\n2026-12-25\n2026-12-26\n");
        log.append(noon("2026-12-31"), "info", "2026-12-31")
            .unwrap();
        assert_eq!(printed(&log), "2026-12-25\n2026-12-26\n2026-12-31\n");
        assert!(folder.join("notes.jsonl").exists());
    }

    #[test]
    fn a_full_day_only_takes_failures_until_they_fill_it_too() {
        let home = tempfile::tempdir().unwrap();
        let log = LogFiles::new(home.path().join("logs"));
        let today = noon("2026-12-24");
        let half = "x".repeat(MAX_BYTES as usize - 100);
        log.append(today, "info", &half).unwrap();
        log.append(today, "info", &"dropped".repeat(20)).unwrap();
        log.append(today, "warn", &"warning".repeat(20)).unwrap();
        log.append(today, "error", &half).unwrap();
        log.append(today, "error", &"too much".repeat(20)).unwrap();
        let lines = printed(&log);
        assert!(!lines.contains("dropped"));
        assert!(lines.contains("warning"));
        assert_eq!(lines.matches(&half).count(), 2);
        assert!(!lines.contains("too much"));
    }

    #[cfg(unix)]
    #[test]
    fn only_the_owner_reads_them() {
        use std::os::unix::fs::PermissionsExt;
        let home = tempfile::tempdir().unwrap();
        let log = LogFiles::new(home.path().join("logs"));
        log.append(noon("2026-12-24"), "info", "line").unwrap();
        let file = fs::metadata(home.path().join("logs/2026-12-24.jsonl")).unwrap();
        assert_eq!(file.permissions().mode() & 0o777, 0o600);
    }
}
