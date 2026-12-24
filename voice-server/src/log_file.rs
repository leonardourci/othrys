use std::{
    env, fs,
    io::{Result, Write},
    path::PathBuf,
};

const MAX_BYTES: u64 = 1024 * 1024;

/// The log of a program that runs without Othrys: the current file and the one before it.
pub struct LogFile {
    current: PathBuf,
    previous: PathBuf,
}

impl LogFile {
    pub fn new(folder: PathBuf) -> Self {
        Self {
            current: folder.join("voice.jsonl"),
            previous: folder.join("voice.previous.jsonl"),
        }
    }

    pub fn standard() -> Option<Self> {
        let folder = if cfg!(target_os = "macos") {
            variable("HOME")?.join("Library/Logs")
        } else if cfg!(windows) {
            variable("LOCALAPPDATA")?
        } else {
            variable("XDG_STATE_HOME")
                .or_else(|| Some(variable("HOME")?.join(".local").join("state")))?
        };
        Some(Self::new(folder.join("othrys-voice-server")))
    }

    pub fn append(&self, line: &str) -> Result<()> {
        if let Some(folder) = self.current.parent() {
            fs::create_dir_all(folder)?;
        }
        if fs::metadata(&self.current).is_ok_and(|file| file.len() >= MAX_BYTES) {
            fs::rename(&self.current, &self.previous)?;
        }
        fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.current)?
            .write_all(format!("{line}\n").as_bytes())
    }

    /// Every line there is, oldest first.
    pub fn read(&self) -> String {
        [&self.previous, &self.current]
            .into_iter()
            .filter_map(|path| fs::read_to_string(path).ok())
            .collect()
    }
}

fn variable(name: &str) -> Option<PathBuf> {
    env::var_os(name)
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_full_file_gives_way_to_a_new_one_and_both_are_read_in_order() {
        let folder = tempfile::tempdir().unwrap();
        let log = LogFile::new(folder.path().join("logs"));
        assert_eq!(log.read(), "");
        log.append("first").unwrap();
        let full = "x".repeat(MAX_BYTES as usize);
        log.append(&full).unwrap();
        log.append("last").unwrap();
        assert_eq!(log.read(), format!("first\n{full}\nlast\n"));
        assert_eq!(fs::read_to_string(&log.current).unwrap(), "last\n");
        log.append(&full).unwrap();
        log.append("newest").unwrap();
        assert_eq!(log.read(), format!("last\n{full}\nnewest\n"));
    }
}
