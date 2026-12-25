use chrono::{Days, NaiveDate};
use std::{
    env, fs, io,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
};

static NEXT_TEMPORARY: AtomicU64 = AtomicU64::new(0);

pub struct Home(PathBuf);

impl Home {
    pub fn standard() -> Self {
        let folder = env::var_os("OTHRYS_VITALS_HOME")
            .map(PathBuf::from)
            .or_else(|| Some(env::home_dir()?.join(".othrys-vitals")))
            .unwrap_or_else(|| PathBuf::from(".othrys-vitals"));
        Self(folder)
    }

    pub fn at(folder: impl Into<PathBuf>) -> Self {
        Self(folder.into())
    }

    pub fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }

    pub fn create_private(&self, folder: &str) -> io::Result<PathBuf> {
        let path = self.path(folder);
        let mut builder = fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
        builder.create(&path)?;
        Ok(path)
    }

    pub fn replace(&self, name: &str, text: &str) -> io::Result<()> {
        self.create_private("")?;
        let sequence = NEXT_TEMPORARY.fetch_add(1, Ordering::Relaxed);
        let unfinished = self.path(&format!("{name}.{}.{sequence}.tmp", std::process::id()));
        fs::write(&unfinished, text)
            .and_then(|()| fs::rename(&unfinished, self.path(name)))
            .inspect_err(|_| {
                let _may_not_exist = fs::remove_file(&unfinished);
            })
    }

    pub fn day_file(&self, folder: &str, day: NaiveDate) -> PathBuf {
        self.path(folder).join(format!("{day}.jsonl"))
    }

    pub fn day_files(&self, folder: &str) -> Vec<(NaiveDate, PathBuf)> {
        let mut files: Vec<(NaiveDate, PathBuf)> = fs::read_dir(self.path(folder))
            .into_iter()
            .flatten()
            .filter_map(|entry| {
                let path = entry.ok()?.path();
                let day = path.file_name()?.to_str()?.strip_suffix(".jsonl")?;
                Some((day.parse().ok()?, path))
            })
            .collect();
        files.sort();
        files
    }

    pub fn older_days(
        &self,
        folder: &str,
        today: NaiveDate,
        keep: u32,
    ) -> io::Result<Vec<(NaiveDate, PathBuf)>> {
        let oldest = today
            .checked_sub_days(Days::new(keep.into()))
            .ok_or_else(|| {
                io::Error::new(io::ErrorKind::InvalidInput, "retention is out of range")
            })?;
        let mut files = self.day_files(folder);
        files.retain(|(day, _)| *day < oldest);
        Ok(files)
    }
}

pub fn remove(file: &Path) -> io::Result<()> {
    match fs::remove_file(file) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}
