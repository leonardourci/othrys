use crate::{set, terminal};
use std::fs;
use std::io::{Error, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub struct Report {
    pub home: PathBuf,
    pub titan: String,
    pub task: Option<String>,
    header: String,
    spool: PathBuf,
    name: String,
}

impl Report {
    pub fn new(program: &str, harness: &str, event: &str) -> Option<Self> {
        let home = set("OTHRYS_HOME")
            .map(PathBuf::from)
            .filter(|home| home.is_absolute())
            .or_else(|| Some(Path::new(program).parent()?.parent()?.to_path_buf()))?;
        let titan = set("OTHRYS_TITAN").unwrap_or_else(|| "default".into());
        let starts_well = titan.starts_with(|first: char| first.is_ascii_alphanumeric());
        if !starts_well || !made_of(&titan, "._-") {
            return None;
        }
        let folder = home.join("titans").join(&titan);
        // An unknown Titan is dropped instead of started; only the default one is made on first use.
        if !folder.is_dir() && titan != "default" {
            return None;
        }

        let task = set("OTHRYS_TASK").filter(|task| made_of(task, "._:$-"));
        let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?;
        let (seconds, milliseconds) = (now.as_secs(), now.subsec_millis());
        let pid = std::process::id();
        let id = format!("hook-{seconds}{milliseconds:03}-{pid}");
        let mut header = format!(
            r#"{{"v":1,"id":"{id}","at":"{}.{milliseconds:03}Z","harness":"{harness}","event":"{event}","#,
            date_time(seconds)
        );
        if matches!(event, "SessionStart" | "UserPromptSubmit") {
            header += &terminal::facts();
        }
        if let Some(task) = &task {
            header += &format!(r#""task":"{task}","#);
        }

        Some(Self {
            spool: folder.join("spool"),
            // The server takes the files in name order, so the time comes first.
            name: format!("{seconds:012}{milliseconds:03}-{pid:010}-{id}.json"),
            home,
            titan,
            task,
            header,
        })
    }

    /// Writes a hidden file and renames it, so the server sees the whole report or none.
    pub fn save(&self, payload: &[u8]) -> Result<(), Error> {
        fs::create_dir_all(&self.spool)?;
        let hidden = self.spool.join(format!(".tmp-{}", self.name));
        let mut line = Vec::with_capacity(self.header.len() + payload.len() + 16);
        line.extend_from_slice(self.header.as_bytes());
        line.extend_from_slice(br#""payload":"#);
        line.extend_from_slice(if payload.trim_ascii().is_empty() {
            b"null"
        } else {
            payload
        });
        // JSON strings hold no raw line breaks, so the report stays valid on one line.
        for byte in &mut line {
            if matches!(byte, b'\n' | b'\r') {
                *byte = b' ';
            }
        }
        line.extend_from_slice(b"}\n");
        fs::File::create(&hidden)?.write_all(&line)?;
        fs::rename(hidden, self.spool.join(&self.name))
    }
}

pub fn made_of(value: &str, others: &str) -> bool {
    value
        .chars()
        .all(|character| character.is_ascii_alphanumeric() || others.contains(character))
}

/// `2026-12-23T18:51:47` in UTC, by Howard Hinnant's days-to-civil algorithm.
fn date_time(seconds: u64) -> String {
    let (days, clock) = (seconds / 86_400 + 719_468, seconds % 86_400);
    let era = days / 146_097;
    let day_of_era = days % 146_097;
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 {
        shifted_month + 3
    } else {
        shifted_month - 9
    };
    let year = year_of_era + era * 400 + u64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}",
        clock / 3_600,
        clock / 60 % 60,
        clock % 60
    )
}

#[cfg(test)]
mod tests {
    use super::date_time;

    #[test]
    fn writes_dates_across_leap_days_and_year_ends() {
        assert_eq!(date_time(0), "1970-01-01T00:00:00");
        assert_eq!(date_time(951_782_400), "2000-02-29T00:00:00");
        assert_eq!(date_time(1_798_051_907), "2026-12-23T18:51:47");
        assert_eq!(date_time(1_798_761_599), "2026-12-31T23:59:59");
        assert_eq!(date_time(1_835_395_200), "2028-02-29T00:00:00");
    }
}
