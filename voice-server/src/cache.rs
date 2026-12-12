use anyhow::{bail, Context, Result};
use fs2::FileExt;
use futures_util::StreamExt;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, SystemTime},
};
use tokio::io::{AsyncSeekExt, AsyncWriteExt};

pub const MODEL_ID: &str = "cohere-transcribe-2.0";
const REPO: &str = "handy-computer/cohere-transcribe-2.0-gguf";
const REVISION: &str = "c5ee570b152bafdede71a08da15a10526d889209";
const FILE: &str = "cohere-transcribe-2.0-Q8_0.gguf";
const SHA256: &str = "5541edf296d1c2eac72aa299d653ad750dc1161c8986e1a3df560c3f1507d9ca";
pub const MODEL_BYTES: u64 = 2_352_361_856;
const LOCK_ATTEMPTS: usize = 120;
const LOCK_RETRY: Duration = Duration::from_millis(500);

#[derive(Clone)]
pub struct Cache {
    root: PathBuf,
    bytes: u64,
    checksum: &'static str,
    checked_snapshots: Arc<Mutex<HashMap<PathBuf, SnapshotCheck>>>,
}

struct SnapshotCheck {
    modified: SystemTime,
    matches: bool,
}

#[derive(Clone, Serialize)]
pub struct ModelInfo {
    pub id: &'static str,
    pub name: &'static str,
    pub filename: &'static str,
    pub bytes: u64,
    pub installed: bool,
    pub license: &'static str,
}

impl Cache {
    pub fn new(root: PathBuf) -> Self {
        Self {
            root,
            bytes: MODEL_BYTES,
            checksum: SHA256,
            checked_snapshots: Arc::default(),
        }
    }

    pub async fn verify(&self, path: PathBuf) -> Result<()> {
        verify_artifact(path, self.bytes, self.checksum.to_owned()).await
    }

    #[cfg(test)]
    pub(crate) fn fixture(root: PathBuf) -> Self {
        let cache = Self {
            root,
            bytes: 5,
            checksum: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
            checked_snapshots: Arc::default(),
        };
        fs::create_dir_all(cache.repo().join("blobs")).unwrap();
        fs::write(cache.blob(), b"hello").unwrap();
        cache
    }
    #[cfg(test)]
    pub(crate) fn hold_lock(&self) -> fs::File {
        self.lock().unwrap()
    }

    pub fn standard() -> Result<Self> {
        let root = if let Some(path) = std::env::var_os("HF_HUB_CACHE") {
            PathBuf::from(path)
        } else if let Some(path) = std::env::var_os("HF_HOME") {
            PathBuf::from(path).join("hub")
        } else {
            let home = std::env::var_os("HOME")
                .or_else(|| std::env::var_os("USERPROFILE"))
                .context("a home directory or HF_HUB_CACHE is required")?;
            PathBuf::from(home).join(".cache/huggingface/hub")
        };
        Ok(Self::new(root))
    }

    fn repo(&self) -> PathBuf {
        self.root
            .join(format!("models--{}", REPO.replace('/', "--")))
    }
    fn blob(&self) -> PathBuf {
        self.repo().join("blobs").join(SHA256)
    }
    fn partial(&self) -> PathBuf {
        self.repo()
            .join("blobs")
            .join(format!("{SHA256}.incomplete"))
    }

    fn matches_snapshot(&self, file: &Path) -> Result<bool> {
        let metadata = match file.metadata() {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Err(error) => return Err(error.into()),
        };
        if !metadata.is_file() || metadata.len() != self.bytes {
            return Ok(false);
        }
        let target = file.canonicalize()?;
        if self.blob().canonicalize().is_ok_and(|blob| blob == target) {
            return Ok(true);
        }
        let modified = metadata.modified()?;
        let mut checked = self.checked_snapshots.lock().unwrap();
        if let Some(previous) = checked
            .get(&target)
            .filter(|entry| entry.modified == modified)
        {
            return Ok(previous.matches);
        }
        let matches = artifact_matches(&target, self.bytes, self.checksum)?;
        checked.insert(target, SnapshotCheck { modified, matches });
        Ok(matches)
    }

    pub fn path(&self) -> Result<Option<PathBuf>> {
        let blob = self.blob();
        if blob.is_file() && blob.metadata()?.len() == self.bytes {
            return Ok(Some(blob));
        }
        let snapshots = self.repo().join("snapshots");
        if !snapshots.exists() {
            return Ok(None);
        }
        for entry in fs::read_dir(snapshots)? {
            let entry = entry?;
            if !entry.file_type()?.is_dir() {
                continue;
            }
            let file = entry.path().join(FILE);
            if self.matches_snapshot(&file)? {
                return Ok(Some(file));
            }
        }
        Ok(None)
    }

    pub fn info(&self) -> Result<ModelInfo> {
        Ok(ModelInfo {
            id: MODEL_ID,
            name: "Cohere Transcribe 2 (Q8)",
            filename: FILE,
            bytes: self.bytes,
            installed: self.path()?.is_some(),
            license: "Apache-2.0",
        })
    }

    fn lock(&self) -> Result<fs::File> {
        let directory = self
            .root
            .join(".locks")
            .join(format!("models--{}", REPO.replace('/', "--")));
        fs::create_dir_all(&directory)?;
        let file = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(directory.join(format!("{SHA256}.lock")))?;
        for _ in 0..LOCK_ATTEMPTS {
            match file.try_lock_exclusive() {
                Ok(()) => return Ok(file),
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(LOCK_RETRY)
                }
                Err(error) => return Err(error.into()),
            }
        }
        bail!("another application is using this model download; retry when it finishes")
    }

    pub async fn download(&self, progress: impl Fn(u64, &str) + Send + Sync) -> Result<PathBuf> {
        let url = format!("https://huggingface.co/{REPO}/resolve/{REVISION}/{FILE}");
        self.download_from(&url, progress).await
    }

    async fn download_from(
        &self,
        url: &str,
        progress: impl Fn(u64, &str) + Send + Sync,
    ) -> Result<PathBuf> {
        let cache = self.clone();
        let _lock = tokio::task::spawn_blocking(move || cache.lock()).await??;
        let blob = self.blob();
        let present = match blob.metadata() {
            Ok(metadata) if metadata.is_file() => true,
            Ok(_) => bail!("pinned model blob is not a file"),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
            Err(error) => return Err(error.into()),
        };
        if present {
            progress(self.bytes, "verifying");
            let cache = self.clone();
            let matches = tokio::task::spawn_blocking(move || {
                artifact_matches(&cache.blob(), cache.bytes, cache.checksum)
            })
            .await??;
            if matches {
                self.publish_snapshot()?;
                return Ok(blob);
            }
        } else if let Some(path) = self.path()? {
            progress(self.bytes, "verifying");
            self.verify(path.clone()).await?;
            return Ok(path);
        }
        fs::create_dir_all(self.repo().join("blobs"))?;
        let partial = self.partial();
        download_partial(Download {
            url,
            path: &partial,
            bytes: self.bytes,
            checksum: self.checksum,
            progress: &progress,
        })
        .await?;
        fs::rename(partial, &blob)?;
        self.publish_snapshot()?;
        Ok(blob)
    }

    fn publish_snapshot(&self) -> Result<()> {
        let snapshot = self.repo().join("snapshots").join(REVISION);
        fs::create_dir_all(&snapshot)?;
        let link = snapshot.join(FILE);
        if self.matches_snapshot(&link)? {
            return Ok(());
        }
        let pending = snapshot.join(format!("{FILE}.incomplete"));
        match fs::remove_file(&pending) {
            Ok(()) => (),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
            Err(error) => return Err(error.into()),
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(format!("../../blobs/{SHA256}"), &pending)?;
        #[cfg(not(unix))]
        fs::hard_link(self.blob(), &pending)?;
        fs::rename(pending, link)?;
        self.checked_snapshots.lock().unwrap().clear();
        Ok(())
    }

    pub async fn delete(&self) -> Result<()> {
        let cache = self.clone();
        let _lock = tokio::task::spawn_blocking(move || cache.lock()).await??;
        let snapshots = self.repo().join("snapshots");
        if snapshots.exists() {
            for entry in fs::read_dir(snapshots)? {
                let entry = entry?;
                if !entry.file_type()?.is_dir() {
                    continue;
                }
                let file = entry.path().join(FILE);
                if self.matches_snapshot(&file)? {
                    fs::remove_file(file)?;
                }
            }
        }
        for file in [self.blob(), self.partial()] {
            if file.exists() {
                fs::remove_file(file)?;
            }
        }
        Ok(())
    }
}

async fn verify_artifact(path: PathBuf, bytes: u64, checksum: String) -> Result<()> {
    tokio::task::spawn_blocking(move || verify(&path, bytes, &checksum)).await?
}

fn verify(path: &Path, bytes: u64, checksum: &str) -> Result<()> {
    if !artifact_matches(path, bytes, checksum)? {
        bail!("model size or checksum does not match the manifest; delete and download it again")
    }
    Ok(())
}

fn artifact_matches(path: &Path, bytes: u64, checksum: &str) -> Result<bool> {
    let mut file = fs::File::open(path)?;
    if file.metadata()?.len() != bytes {
        return Ok(false);
    }
    let mut hash = Sha256::new();
    let mut buffer = vec![0; 1024 * 1024];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
    }
    Ok(hex::encode(hash.finalize()) == checksum)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn verification_rejects_corruption_even_when_the_file_has_the_expected_size() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("model");
        fs::write(&path, b"hello").unwrap();
        let hash = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
        verify(&path, 5, hash).unwrap();
        fs::write(&path, b"world").unwrap();
        assert!(verify(&path, 5, hash).is_err());
    }
    #[tokio::test]
    async fn deleting_the_selected_model_preserves_other_shared_cache_models() {
        let folder = tempfile::tempdir().unwrap();
        let cache = Cache::fixture(folder.path().to_owned());
        let snapshot = cache.repo().join("snapshots/revision");
        fs::create_dir_all(&snapshot).unwrap();
        fs::create_dir_all(cache.repo().join("blobs")).unwrap();
        fs::remove_file(cache.blob()).unwrap();
        let unrelated = cache.repo().join("snapshots/unrelated");
        fs::create_dir_all(&unrelated).unwrap();
        fs::write(unrelated.join(FILE), b"world").unwrap();
        assert!(!cache.info().unwrap().installed);
        fs::write(snapshot.join(FILE), b"hello").unwrap();
        assert!(cache.info().unwrap().installed);
        fs::write(cache.blob(), b"hello").unwrap();
        let other = cache.repo().join("blobs/other");
        fs::write(&other, b"keep").unwrap();
        cache.delete().await.unwrap();
        assert!(!cache.blob().exists());
        assert!(!snapshot.join(FILE).exists());
        assert_eq!(fs::read(unrelated.join(FILE)).unwrap(), b"world");
        assert_eq!(fs::read(other).unwrap(), b"keep");
    }
}

struct Download<'a> {
    url: &'a str,
    path: &'a Path,
    bytes: u64,
    checksum: &'a str,
    progress: &'a (dyn Fn(u64, &str) + Send + Sync),
}

async fn download_partial(input: Download<'_>) -> Result<()> {
    let Download {
        url,
        path,
        bytes,
        checksum,
        progress,
    } = input;
    let mut file = tokio::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)
        .await?;
    let mut received = file.metadata().await?.len();
    if received > bytes {
        file.set_len(0).await?;
        received = 0;
    }
    file.seek(std::io::SeekFrom::Start(received)).await?;
    if received < bytes {
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(20))
            .timeout(Duration::from_secs(3600))
            .build()?;
        let response = client
            .get(url)
            .header("Range", format!("bytes={received}-"))
            .send()
            .await?
            .error_for_status()?;
        if response.status() == reqwest::StatusCode::PARTIAL_CONTENT {
            let range = response
                .headers()
                .get("content-range")
                .and_then(|h| h.to_str().ok())
                .unwrap_or("");
            if !range.starts_with(&format!("bytes {received}-"))
                || !range.ends_with(&format!("/{bytes}"))
            {
                bail!("the model download returned an invalid range")
            }
        } else if received > 0 {
            file.set_len(0).await?;
            file.seek(std::io::SeekFrom::Start(0)).await?;
            received = 0;
        }
        progress(received, "downloading");
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = match chunk {
                Ok(chunk) => chunk,
                Err(error) => {
                    file.flush().await?;
                    return Err(error.into());
                }
            };
            received += chunk.len() as u64;
            if received > bytes {
                bail!("the model download is larger than expected")
            }
            file.write_all(&chunk).await?;
            progress(received, "downloading");
        }
    }
    file.sync_all().await?;
    drop(file);
    progress(received, "verifying");
    if received != bytes {
        bail!("model download interrupted; retry to resume")
    }
    let downloaded = path.to_path_buf();
    let checksum = checksum.to_owned();
    let matches =
        tokio::task::spawn_blocking(move || artifact_matches(&downloaded, bytes, &checksum))
            .await??;
    if !matches {
        fs::remove_file(path)?;
        bail!("downloaded model size or checksum does not match the manifest");
    }
    Ok(())
}

#[cfg(test)]
mod download_tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    const HELLO_SHA: &str = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";

    async fn host(response: &'static str, required_range: Option<&'static str>) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/model", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = Vec::new();
            let mut buffer = [0; 1024];
            while request.len() < 8192 {
                let count = socket.read(&mut buffer).await.unwrap();
                if count == 0 {
                    return;
                }
                request.extend_from_slice(&buffer[..count]);
                if request.ends_with(b"\r\n\r\n") {
                    break;
                }
            }
            let request = String::from_utf8(request).unwrap().to_lowercase();
            let correct = required_range.is_none_or(|range| request.contains(range));
            let response = if correct {
                response
            } else {
                "HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n"
            };
            socket.write_all(response.as_bytes()).await.unwrap();
        });
        url
    }

    async fn fetch(path: &Path, url: &str) -> Result<()> {
        download_partial(Download {
            url,
            path,
            bytes: 5,
            checksum: HELLO_SHA,
            progress: &|_, _| {},
        })
        .await
    }

    #[tokio::test]
    async fn explicit_download_repairs_the_corrupt_pinned_blob() {
        let folder = tempfile::tempdir().unwrap();
        let cache = Cache::fixture(folder.path().to_owned());
        fs::write(cache.blob(), b"world").unwrap();
        let pinned_snapshot = cache.repo().join("snapshots").join(REVISION).join(FILE);
        fs::create_dir_all(pinned_snapshot.parent().unwrap()).unwrap();
        fs::hard_link(cache.blob(), &pinned_snapshot).unwrap();
        let unrelated_snapshot = cache.repo().join("snapshots/unrelated").join(FILE);
        fs::create_dir_all(unrelated_snapshot.parent().unwrap()).unwrap();
        fs::write(&unrelated_snapshot, b"other").unwrap();
        let unrelated_blob = cache.repo().join("blobs/other");
        fs::write(&unrelated_blob, b"other").unwrap();

        let url = host("HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello", None).await;
        let repaired = cache.download_from(&url, |_, _| {}).await.unwrap();

        assert_eq!(repaired, cache.blob());
        assert_eq!(fs::read(repaired).unwrap(), b"hello");
        assert_eq!(fs::read(&pinned_snapshot).unwrap(), b"hello");
        assert_eq!(fs::read(unrelated_snapshot).unwrap(), b"other");
        assert_eq!(fs::read(&unrelated_blob).unwrap(), b"other");
        assert!(!cache.partial().exists());
        fs::remove_file(&pinned_snapshot).unwrap();
        fs::hard_link(&unrelated_blob, &pinned_snapshot).unwrap();
        let reused = cache
            .download_from("http://127.0.0.1:1/not-needed", |_, _| {})
            .await
            .unwrap();
        assert_eq!(reused, cache.blob());
        assert_eq!(fs::read(&pinned_snapshot).unwrap(), b"hello");
    }

    #[tokio::test]
    async fn a_partial_model_resumes_at_the_saved_byte_and_is_checksum_verified() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("model.incomplete");
        fs::write(&path, b"he").unwrap();
        let url = host("HTTP/1.1 206 Partial Content\r\nContent-Length: 3\r\nContent-Range: bytes 2-4/5\r\n\r\nllo",Some("range: bytes=2-")).await;
        fetch(&path, &url).await.unwrap();
        assert_eq!(fs::read(path).unwrap(), b"hello");
    }

    #[tokio::test]
    async fn a_host_ignoring_range_restarts_the_partial_file_instead_of_appending() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("model.incomplete");
        fs::write(&path, b"he").unwrap();
        let url = host("HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhello", None).await;
        fetch(&path, &url).await.unwrap();
        assert_eq!(fs::read(path).unwrap(), b"hello");
    }

    #[tokio::test]
    async fn a_complete_partial_is_verified_without_another_network_request() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("model.incomplete");
        fs::write(&path, b"hello").unwrap();
        fetch(&path, "http://127.0.0.1:1/not-needed").await.unwrap();
        fs::write(&path, b"world").unwrap();
        assert!(fetch(&path, "http://127.0.0.1:1/not-needed").await.is_err());
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn a_broken_transfer_preserves_the_saved_prefix_for_retry() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("model.incomplete");
        let url = host("HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nhe", None).await;
        assert!(fetch(&path, &url).await.is_err());
        assert_eq!(fs::read(&path).unwrap(), b"he");
        let url = host("HTTP/1.1 206 Partial Content\r\nContent-Length: 3\r\nContent-Range: bytes 2-4/5\r\n\r\nllo",Some("range: bytes=2-")).await;
        fetch(&path, &url).await.unwrap();
        assert_eq!(fs::read(path).unwrap(), b"hello");
    }
}
