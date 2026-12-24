use crate::{
    cache::{Cache, ModelInfo, MODEL_BYTES, MODEL_ID},
    engine::Engine,
    idle_expired,
    telemetry::{failure_code, Event, Events},
};
use anyhow::{Context, Result};
use axum::{
    body::Body,
    extract::Request,
    extract::{DefaultBodyLimit, Multipart, State},
    http::{header, HeaderMap, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    convert::Infallible,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant, SystemTime},
};
use tokio::{sync::Mutex as AsyncMutex, task::JoinHandle};

const LEASE_SECONDS: u64 = 60;
const IDLE_CHECK_SECONDS: u64 = 10;
const HEARTBEAT_SECONDS: u64 = 30;
const NEVER: u64 = u64::MAX;

type Failure = (StatusCode, Json<serde_json::Value>);
fn failure(status: StatusCode, code: &str, message: &str) -> Failure {
    (
        status,
        Json(serde_json::json!({"error": message, "code": code})),
    )
}

#[derive(Default)]
struct Progress {
    phase: String,
    bytes: u64,
    error: Option<String>,
}

struct Clients {
    connected: usize,
    changed: Instant,
}

impl Clients {
    fn absent_for(&self) -> Duration {
        if self.connected > 0 {
            Duration::ZERO
        } else {
            self.changed.elapsed()
        }
    }
}

pub struct Service {
    cache: Cache,
    events: Events,
    started: Instant,
    clients: Mutex<Clients>,
    engine: AsyncMutex<Option<Engine>>,
    verified: AsyncMutex<Option<(PathBuf, SystemTime)>>,
    progress: Mutex<Progress>,
    leases: Mutex<HashMap<String, Instant>>,
    last_activity: Mutex<Instant>,
    idle_ms: AtomicU64,
    loading: AtomicBool,
    downloading: AtomicBool,
    download: Mutex<Option<JoinHandle<()>>>,
    controls: AsyncMutex<()>,
    discarded: AtomicBool,
    #[cfg(test)]
    worker: Option<PathBuf>,
}

struct Client(Arc<Service>);

impl Client {
    fn connect(service: Arc<Service>) -> Self {
        service.clients.lock().unwrap().connected += 1;
        Self(service)
    }
}

impl Drop for Client {
    fn drop(&mut self) {
        let mut clients = self.0.clients.lock().unwrap();
        clients.connected -= 1;
        clients.changed = Instant::now();
    }
}

struct ActiveEngine {
    engine: Option<Engine>,
    service: Arc<Service>,
    unload_reason: &'static str,
}

impl Drop for ActiveEngine {
    fn drop(&mut self) {
        if self.engine.is_some() {
            self.engine.take();
            self.service.events.emit(Event::Unload {
                reason: self.unload_reason,
            });
            self.service.phase("unloaded", None);
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Status {
    phase: String,
    model: ModelInfo,
    models: Vec<ModelInfo>,
    downloaded_bytes: u64,
    total_bytes: u64,
    capabilities: serde_json::Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    lease: Option<String>,
}

fn milliseconds_since(started: Instant) -> f64 {
    started.elapsed().as_secs_f64() * 1000.0
}

impl Service {
    pub fn new(cache: Cache) -> Arc<Self> {
        Arc::new(Self {
            cache,
            events: Events::default(),
            started: Instant::now(),
            clients: Mutex::new(Clients {
                connected: 0,
                changed: Instant::now(),
            }),
            engine: AsyncMutex::new(None),
            verified: AsyncMutex::new(None),
            progress: Mutex::new(Progress::default()),
            leases: Mutex::new(HashMap::new()),
            last_activity: Mutex::new(Instant::now()),
            idle_ms: AtomicU64::new(300_000),
            loading: AtomicBool::new(false),
            downloading: AtomicBool::new(false),
            download: Mutex::new(None),
            controls: AsyncMutex::new(()),
            discarded: AtomicBool::new(false),
            #[cfg(test)]
            worker: None,
        })
    }

    /// Resolves once no client has listened to the events for `limit`.
    /// A client that leaves during a sleep is still absent for less than `limit` after it,
    /// so the next sleep covers exactly what is left.
    pub async fn abandoned(&self, limit: Duration) {
        loop {
            let absent = self.clients.lock().unwrap().absent_for();
            if absent >= limit {
                return;
            }
            tokio::time::sleep(limit - absent).await;
        }
    }

    pub fn started(&self) {
        self.events.emit(Event::ServerStart {
            version: env!("CARGO_PKG_VERSION"),
        });
    }

    pub fn stopped(&self, reason: &'static str) {
        self.events.emit(Event::ServerStop {
            reason,
            duration_ms: milliseconds_since(self.started),
        });
    }

    fn failed(&self, stage: &'static str, error: &anyhow::Error) {
        self.events.emit(Event::Error {
            stage,
            code: failure_code(error),
        });
    }

    fn touch(&self) {
        *self.last_activity.lock().unwrap() = Instant::now();
    }
    fn phase(&self, phase: &str, error: Option<&str>) {
        let mut progress = self.progress.lock().unwrap();
        progress.phase = phase.into();
        progress.error = error.map(str::to_owned);
    }
    fn recording(&self) -> bool {
        let now = Instant::now();
        let mut leases = self.leases.lock().unwrap();
        leases.retain(|_, expires| *expires > now);
        !leases.is_empty()
    }
    fn status(&self, lease: Option<String>) -> Result<Status> {
        let model = self.cache.info()?;
        let progress = self.progress.lock().unwrap();
        let phase = if progress.phase.is_empty() {
            if model.installed {
                "unloaded".into()
            } else {
                "missing".into()
            }
        } else {
            progress.phase.clone()
        };
        Ok(Status {
            phase,
            models: vec![model.clone()],
            model,
            downloaded_bytes: progress.bytes,
            total_bytes: MODEL_BYTES,
            error: progress.error.clone(),
            lease,
            capabilities: serde_json::json!({"warm":true,"download":true,"delete":true}),
        })
    }
    async fn ensure_loaded(&self, engine: &mut Option<Engine>) -> Result<()> {
        if engine.is_some() {
            return Ok(());
        }
        let path = self.cache.path()?.context("model missing")?;
        let identity = (path.clone(), path.metadata()?.modified()?);
        let mut verified = self.verified.lock().await;
        if verified.as_ref() != Some(&identity) {
            self.phase("verifying", None);
            let started = Instant::now();
            self.cache
                .verify(path.clone())
                .await
                .inspect_err(|error| self.failed("verify", error))?;
            self.events.emit(Event::Verify {
                duration_ms: milliseconds_since(started),
            });
            *verified = Some(identity);
        }
        self.phase("loading", None);
        self.events.emit(Event::LoadStart);
        let started = Instant::now();
        let loaded = self
            .load_engine(&path)
            .await
            .inspect_err(|error| self.failed("load", error))?;
        self.events.emit(Event::LoadEnd {
            duration_ms: milliseconds_since(started),
        });
        *engine = Some(loaded);
        self.touch();
        self.phase("ready", None);
        Ok(())
    }
    async fn load_engine(&self, path: &std::path::Path) -> Result<Engine> {
        #[cfg(test)]
        if let Some(worker) = &self.worker {
            let mut command = tokio::process::Command::new("python3");
            command.arg(worker).arg(path);
            return Engine::start(command).await;
        }
        Engine::load(path).await
    }
    async fn unload_if_idle(&self, discard: bool) {
        self.unload_for_policy(discard, false).await;
    }
    async fn unload_for_policy(&self, discard: bool, changed: bool) {
        let recording = self.recording();
        let milliseconds = self.idle_ms.load(Ordering::Relaxed);
        let limit = if milliseconds == NEVER {
            None
        } else {
            Some(Duration::from_millis(milliseconds))
        };
        let elapsed = self.last_activity.lock().unwrap().elapsed();
        if milliseconds == 0 && !discard && !changed && elapsed < Duration::from_secs(LEASE_SECONDS)
        {
            return;
        }
        if !idle_expired(elapsed, limit, recording) {
            return;
        }
        if let Ok(mut engine) = self.engine.try_lock() {
            if engine.take().is_some() {
                self.events.emit(Event::Unload {
                    reason: if discard && milliseconds == 0 {
                        "discard"
                    } else {
                        "idle_policy"
                    },
                });
                self.phase("unloaded", None);
            }
        }
    }
}

pub fn router(service: Arc<Service>) -> Router {
    let watcher = Arc::downgrade(&service);
    tokio::spawn(async move {
        let mut timer = tokio::time::interval(Duration::from_secs(IDLE_CHECK_SECONDS));
        loop {
            timer.tick().await;
            let Some(service) = watcher.upgrade() else {
                break;
            };
            if service.recording() {
                service.touch();
            }
            service
                .unload_if_idle(service.discarded.load(Ordering::SeqCst))
                .await;
        }
    });
    Router::new()
        .route("/voice/status", get(status))
        .route("/voice/events", post(events))
        .route("/voice/warm", post(warm))
        .route("/voice/download", post(download))
        .route("/voice/model", delete(remove))
        .route("/v1/audio/transcriptions", post(transcribe))
        .layer(middleware::from_fn(
            |request: Request, next: Next| async move {
                if request.headers().contains_key("origin") {
                    return failure(
                        StatusCode::FORBIDDEN,
                        "FORBIDDEN",
                        "Use the Othrys transcription endpoint.",
                    )
                    .into_response();
                }
                next.run(request).await
            },
        ))
        .layer(DefaultBodyLimit::max(crate::engine::MAX_AUDIO_BYTES))
        .with_state(service)
}

async fn status(
    State(service): State<Arc<Service>>,
    headers: HeaderMap,
) -> Result<Json<Status>, Failure> {
    if let Some(policy) = headers.get("x-othrys-idle-unload") {
        let policy = policy.to_str().map_err(|_| {
            failure(
                StatusCode::BAD_REQUEST,
                "VALIDATION_ERROR",
                "Unknown idle unload policy.",
            )
        })?;
        let _control = service.controls.lock().await;
        let milliseconds = idle_milliseconds(policy)?;
        if service.idle_ms.swap(milliseconds, Ordering::Relaxed) != milliseconds {
            service.unload_for_policy(false, true).await;
        }
    }
    status_with_lease(&service, None)
}

/// One event per line while the client listens, after the ones that waited for a client.
/// Blank lines keep a quiet connection open.
/// The stream ends for a client too slow to get every event.
async fn events(State(service): State<Arc<Service>>) -> Response {
    let (kept, live) = service.events.subscribe();
    let client = Client::connect(service);
    let lines = futures_util::stream::unfold(
        (kept, live, client),
        |(mut kept, mut live, client)| async move {
            let heartbeat = Duration::from_secs(HEARTBEAT_SECONDS);
            let line = match kept.pop_front() {
                Some(line) => line,
                None => match tokio::time::timeout(heartbeat, live.recv()).await {
                    Ok(Ok(line)) => line,
                    Ok(Err(_)) => return None,
                    Err(_) => String::new(),
                },
            };
            Some((
                Ok::<_, Infallible>(format!("{line}\n")),
                (kept, live, client),
            ))
        },
    );
    (
        [(header::CONTENT_TYPE, "application/x-ndjson")],
        Body::from_stream(lines),
    )
        .into_response()
}

fn idle_milliseconds(policy: &str) -> Result<u64, Failure> {
    let seconds = match policy {
        "never" => return Ok(NEVER),
        "immediately" => 0,
        "sec15" => 15,
        "min2" => 120,
        "min5" => 300,
        "min10" => 600,
        "min15" => 900,
        "hour1" => 3600,
        _ => {
            return Err(failure(
                StatusCode::BAD_REQUEST,
                "VALIDATION_ERROR",
                "Unknown idle unload policy.",
            ))
        }
    };
    Ok(seconds * 1000)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Warm {
    lease: Option<String>,
    release: Option<bool>,
    discard: Option<bool>,
    idle_unload: Option<String>,
}

async fn warm(
    State(service): State<Arc<Service>>,
    Json(input): Json<Warm>,
) -> Result<Json<serde_json::Value>, Failure> {
    let _control = service.controls.lock().await;
    if let Some(policy) = input.idle_unload {
        service
            .idle_ms
            .store(idle_milliseconds(&policy)?, Ordering::Relaxed);
    }
    service.touch();
    service
        .discarded
        .store(input.discard == Some(true), Ordering::SeqCst);
    let lease = if input.release == Some(true) {
        if let Some(id) = input.lease {
            service.leases.lock().unwrap().remove(&id);
        }
        service.unload_if_idle(input.discard == Some(true)).await;
        None
    } else {
        let mut leases = service.leases.lock().unwrap();
        let id = input
            .lease
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        leases.insert(
            id.clone(),
            Instant::now() + Duration::from_secs(LEASE_SECONDS),
        );
        Some(id)
    };
    if lease.is_some()
        && !service.downloading.load(Ordering::Relaxed)
        && service
            .cache
            .path()
            .map_err(|_| {
                failure(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "VOICE_UNAVAILABLE",
                    "Model cache could not be read.",
                )
            })?
            .is_some()
        && !service.loading.swap(true, Ordering::SeqCst)
    {
        let app = service.clone();
        tokio::spawn(async move {
            let mut engine = app.engine.lock().await;
            if app.ensure_loaded(&mut engine).await.is_err() {
                engine.take();
                app.phase("error", Some("The model could not be verified or loaded. Delete it and download it again."));
            }
            drop(engine);
            app.unload_if_idle(app.discarded.load(Ordering::SeqCst))
                .await;
            app.loading.store(false, Ordering::SeqCst);
        });
    }
    let status = service.status(lease).map_err(|_| {
        failure(
            StatusCode::SERVICE_UNAVAILABLE,
            "VOICE_UNAVAILABLE",
            "Model cache could not be read.",
        )
    })?;
    let phase = if !status.model.installed {
        "missing"
    } else if status.phase == "ready" {
        "ready"
    } else {
        "loading"
    };
    let mut body = serde_json::to_value(&status).unwrap();
    body["status"] = serde_json::to_value(&status).unwrap();
    body["phase"] = phase.into();
    Ok(Json(body))
}

fn status_with_lease(service: &Service, lease: Option<String>) -> Result<Json<Status>, Failure> {
    service.status(lease).map(Json).map_err(|_| {
        failure(
            StatusCode::SERVICE_UNAVAILABLE,
            "VOICE_UNAVAILABLE",
            "Model cache could not be read.",
        )
    })
}

async fn download(State(service): State<Arc<Service>>) -> Result<Json<Status>, Failure> {
    let _control = service.controls.lock().await;
    if !service.downloading.swap(true, Ordering::SeqCst) {
        service.phase("downloading", None);
        let app = service.clone();
        let task = tokio::spawn(async move {
            let mut engine = app.engine.lock().await;
            app.events.emit(Event::DownloadStart);
            let started = Instant::now();
            let outcome = app
                .cache
                .download(|bytes, phase| {
                    let mut progress = app.progress.lock().unwrap();
                    progress.bytes = bytes;
                    progress.phase = phase.into();
                })
                .await;
            match outcome {
                Ok(path) => {
                    app.events.emit(Event::DownloadEnd {
                        bytes: MODEL_BYTES,
                        duration_ms: milliseconds_since(started),
                    });
                    if let Ok(modified) = path.metadata().and_then(|info| info.modified()) {
                        *app.verified.lock().await = Some((path, modified));
                    }
                    if app.ensure_loaded(&mut engine).await.is_err() {
                        engine.take();
                        app.phase("error", Some("The downloaded model could not be loaded."));
                    }
                }
                Err(error) => {
                    app.failed("download", &error);
                    app.phase(
                        "error",
                        Some(
                            "Model download failed. Retry to resume, or delete it to start again.",
                        ),
                    );
                }
            }
            app.downloading.store(false, Ordering::SeqCst);
        });
        *service.download.lock().unwrap() = Some(task);
    }
    status_with_lease(&service, None)
}

async fn remove(State(service): State<Arc<Service>>) -> Result<Json<Status>, Failure> {
    let _control = service.controls.lock().await;
    if service.recording() {
        return Err(failure(
            StatusCode::CONFLICT,
            "VOICE_BUSY",
            "Stop recording before deleting the model.",
        ));
    }
    let task = service.download.lock().unwrap().take();
    if let Some(task) = task {
        task.abort();
        let _ = task.await;
    }
    service.downloading.store(false, Ordering::SeqCst);
    let mut engine = service
        .engine
        .try_lock()
        .map_err(|_| failure(StatusCode::CONFLICT, "VOICE_BUSY", "The model is in use."))?;
    if engine.take().is_some() {
        service.events.emit(Event::Unload { reason: "delete" });
    }
    service.verified.lock().await.take();
    service.cache.delete().await.map_err(|_| {
        failure(
            StatusCode::SERVICE_UNAVAILABLE,
            "VOICE_UNAVAILABLE",
            "The model could not be deleted.",
        )
    })?;
    service.phase("missing", None);
    service.progress.lock().unwrap().bytes = 0;
    status_with_lease(&service, None)
}

async fn transcribe(
    State(service): State<Arc<Service>>,
    mut multipart: Multipart,
) -> Result<Json<serde_json::Value>, Failure> {
    let mut audio = None;
    let mut language = None;
    while let Some(field) = multipart.next_field().await.map_err(|_| {
        failure(
            StatusCode::BAD_REQUEST,
            "VALIDATION_ERROR",
            "Invalid multipart recording.",
        )
    })? {
        match field.name() {
            Some("file") => {
                audio = Some(field.bytes().await.map_err(|_| {
                    failure(
                        StatusCode::BAD_REQUEST,
                        "VALIDATION_ERROR",
                        "Recording could not be read.",
                    )
                })?)
            }
            Some("language") => {
                language = Some(field.text().await.map_err(|_| {
                    failure(
                        StatusCode::BAD_REQUEST,
                        "VALIDATION_ERROR",
                        "Invalid language.",
                    )
                })?)
            }
            Some("model") => {
                let model = field.text().await.unwrap_or_default();
                if model != MODEL_ID {
                    return Err(failure(
                        StatusCode::BAD_REQUEST,
                        "VALIDATION_ERROR",
                        "Unknown model.",
                    ));
                }
            }
            _ => {}
        }
    }
    let audio = audio.filter(|bytes| !bytes.is_empty()).ok_or_else(|| {
        failure(
            StatusCode::BAD_REQUEST,
            "VALIDATION_ERROR",
            "An audio file is required.",
        )
    })?;
    if service.downloading.load(Ordering::Relaxed) || service.cache.path().ok().flatten().is_none()
    {
        return Err(failure(
            StatusCode::CONFLICT,
            "MODEL_MISSING",
            "Download Cohere Transcribe 2 before recording.",
        ));
    }
    let mut engine = service.engine.lock().await;
    if service.ensure_loaded(&mut engine).await.is_err() {
        engine.take();
        service.phase("error", Some("The voice model could not be loaded."));
        return Err(failure(
            StatusCode::SERVICE_UNAVAILABLE,
            "VOICE_UNAVAILABLE",
            "The voice model could not be loaded.",
        ));
    }
    service.touch();
    let mut active = ActiveEngine {
        engine: engine.take(),
        service: service.clone(),
        unload_reason: "cancelled",
    };
    let outcome = active
        .engine
        .as_mut()
        .unwrap()
        .transcribe(&audio, language.filter(|value| value != "auto"))
        .await;
    drop(audio);
    service.touch();
    match outcome {
        Ok(transcription) => {
            if let Some(metrics) = transcription.metrics {
                service.events.emit(Event::Transcription {
                    audio_seconds: metrics.audio_seconds,
                    decode_ms: metrics.decode_ms,
                    inference_ms: metrics.inference_ms,
                    duration_ms: metrics.decode_ms + metrics.inference_ms,
                });
            }
            active.unload_reason = "idle_policy";
            if service.idle_ms.load(Ordering::Relaxed) != 0 || service.recording() {
                *engine = active.engine.take();
            }
            Ok(Json(serde_json::json!({"text":transcription.text})))
        }
        Err(error) => {
            service.failed("transcribe", &error);
            active.unload_reason = "error";
            Err(failure(
                StatusCode::UNPROCESSABLE_ENTITY,
                "TRANSCRIPTION_FAILED",
                "Audio could not be transcribed.",
            ))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::fs;
    use tower::ServiceExt;
    struct Running {
        service: Arc<Service>,
        url: String,
        client: reqwest::Client,
        task: JoinHandle<()>,
        folder: tempfile::TempDir,
    }
    impl Drop for Running {
        fn drop(&mut self) {
            self.task.abort();
            if let Ok(mut engine) = self.service.engine.try_lock() {
                engine.take();
            }
        }
    }
    impl Running {
        async fn new() -> Self {
            let folder = tempfile::tempdir().unwrap();
            let script = folder.path().join("engine-worker.py");
            fs::write(&script, include_str!("../tests/fixtures/engine-worker.py")).unwrap();
            let cache = Cache::fixture(folder.path().join("hub"));
            let mut service = Service::new(cache);
            Arc::get_mut(&mut service).unwrap().worker = Some(script);
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = format!("http://{}", listener.local_addr().unwrap());
            let app = router(service.clone());
            let task = tokio::spawn(async move {
                axum::serve(listener, app).await.unwrap();
            });
            let client = reqwest::Client::builder()
                .timeout(Duration::from_secs(15))
                .build()
                .unwrap();
            Self {
                service,
                url,
                client,
                task,
                folder,
            }
        }
        async fn warm(&self, body: Value) -> Value {
            self.client
                .post(format!("{}/voice/warm", self.url))
                .header("content-type", "application/json")
                .body(body.to_string())
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap()
        }
        async fn status(&self) -> Value {
            self.client
                .get(format!("{}/voice/status", self.url))
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap()
        }
        async fn phase(&self, expected: &str) {
            tokio::time::timeout(Duration::from_secs(10), async {
                loop {
                    if self.status().await["phase"] == expected {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .unwrap();
        }
        #[cfg(unix)]
        async fn worker_exited(&self) {
            let pid: i32 = fs::read_to_string(self.folder.path().join("worker.pid"))
                .unwrap()
                .parse()
                .unwrap();
            tokio::time::timeout(Duration::from_secs(5), async {
                loop {
                    let alive = unsafe { libc::kill(pid, 0) } == 0;
                    if !alive {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .unwrap();
        }
        async fn entered(&self, name: &str) {
            let marker = self.folder.path().join(format!("{name}.entered"));
            tokio::time::timeout(Duration::from_secs(10), async {
                while !marker.exists() {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .unwrap();
        }
    }
    #[tokio::test]
    async fn a_client_hears_what_it_missed_and_the_model_load_and_stops_counting_when_it_leaves() {
        let running = Running::new().await;
        running.service.started();
        let mut events = running
            .client
            .post(format!("{}/voice/events", running.url))
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap();
        assert_eq!(running.service.clients.lock().unwrap().connected, 1);
        running.warm(json!({})).await;
        let mut heard = String::new();
        while !heard.contains("voice.model.load.end") {
            let chunk = events.chunk().await.unwrap().unwrap();
            heard.push_str(std::str::from_utf8(&chunk).unwrap());
        }
        let heard: Vec<Value> = heard
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        let operations: Vec<&Value> = heard.iter().map(|line| &line["operation"]).collect();
        assert_eq!(
            operations,
            [
                "voice.server.start",
                "voice.model.verify",
                "voice.model.load.start",
                "voice.model.load.end"
            ]
        );
        drop(events);
        tokio::time::timeout(Duration::from_secs(5), async {
            while running.service.clients.lock().unwrap().connected > 0 {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
    }
    #[tokio::test]
    async fn a_changed_idle_policy_unloads_a_ready_model_without_a_recording() {
        let running = Running::new().await;
        let warm = running.warm(json!({"idleUnload":"never"})).await;
        running.phase("ready").await;
        running
            .warm(json!({"lease":warm["lease"],"release":true}))
            .await;
        assert_eq!(running.status().await["phase"], "ready");
        let navigation: Value = running
            .client
            .get(format!(
                "{}/voice/status?idleUnload=immediately",
                running.url
            ))
            .header("sec-fetch-mode", "navigate")
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(navigation["phase"], "ready");
        let status: Value = running
            .client
            .get(format!("{}/voice/status", running.url))
            .header("x-othrys-idle-unload", "immediately")
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(status["phase"], "unloaded");
        assert_eq!(status["model"]["installed"], true);
        assert!(status.get("lease").is_none());
        assert_eq!(running.status().await["phase"], "unloaded");
    }
    #[tokio::test]
    async fn discarding_while_the_native_worker_loads_applies_immediate_unload_after_loading() {
        let running = Running::new().await;
        let hold = running.folder.path().join("load.hold");
        fs::write(&hold, b"").unwrap();
        let warm = running.warm(json!({"idleUnload":"immediately"})).await;
        running.entered("load").await;
        running
            .warm(json!({"lease":warm["lease"],"release":true,"discard":true}))
            .await;
        fs::remove_file(hold).unwrap();
        tokio::time::timeout(Duration::from_secs(5), async {
            while running.service.loading.load(Ordering::SeqCst) {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert_eq!(running.status().await["phase"], "unloaded");
        assert!(running.service.engine.lock().await.is_none());
        #[cfg(unix)]
        running.worker_exited().await;
    }
    #[tokio::test]
    async fn renewing_an_expired_recording_lease_keeps_its_identity_and_can_be_released() {
        let running = Running::new().await;
        let warm = running.warm(json!({})).await;
        let id = warm["lease"].as_str().unwrap();
        running
            .service
            .leases
            .lock()
            .unwrap()
            .insert(id.to_owned(), Instant::now() - Duration::from_secs(1));
        assert!(!running.service.recording());
        let renewed = running.warm(json!({"lease":id})).await;
        assert_eq!(renewed["lease"], id);
        running
            .warm(json!({"lease":id,"release":true,"discard":true}))
            .await;
        assert!(!running.service.recording());
    }
    #[tokio::test]
    async fn deletion_waiting_on_the_shared_cache_blocks_recording_and_download() {
        let running = Running::new().await;
        let lock = running.service.cache.hold_lock();
        let deleting = running
            .client
            .delete(format!("{}/voice/model", running.url))
            .send();
        let deleting = tokio::spawn(deleting);
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if running.service.controls.try_lock().is_err() {
                    break;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        let request = Request::builder()
            .method("POST")
            .uri("/voice/warm")
            .header("content-type", "application/json")
            .body(axum::body::Body::from("{}"))
            .unwrap();
        let mut acquiring = Box::pin(router(running.service.clone()).oneshot(request));
        assert!(futures_util::poll!(acquiring.as_mut()).is_pending());
        let request = Request::builder()
            .method("POST")
            .uri("/voice/download")
            .body(axum::body::Body::empty())
            .unwrap();
        let mut downloading = Box::pin(router(running.service.clone()).oneshot(request));
        assert!(futures_util::poll!(downloading.as_mut()).is_pending());
        assert!(!running.service.downloading.load(Ordering::SeqCst));
        drop(downloading);
        drop(lock);
        assert_eq!(deleting.await.unwrap().unwrap().status(), 200);
        let response = acquiring.await.unwrap();
        assert_eq!(response.status(), 200);
        let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
            .await
            .unwrap();
        let acquired: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(acquired["phase"], "missing");
        assert!(!acquired["model"]["installed"].as_bool().unwrap());
    }
    #[tokio::test]
    async fn native_transcription_protects_busy_deletion_and_immediate_unload_follows_text() {
        let running = Running::new().await;
        let warm = running.warm(json!({"idleUnload":"immediately"})).await;
        running.phase("ready").await;
        running
            .warm(json!({"lease":warm["lease"],"release":true}))
            .await;
        assert_eq!(running.status().await["phase"], "ready");
        let hold = running.folder.path().join("transcribe.hold");
        fs::write(&hold, b"").unwrap();
        let response = running.client.post(format!("{}/v1/audio/transcriptions",running.url)).header("content-type","multipart/form-data; boundary=audio").body("--audio\r\nContent-Disposition: form-data; name=\"file\"; filename=\"clip.webm\"\r\n\r\naudio\r\n--audio--\r\n").send();
        let response = tokio::spawn(response);
        running.entered("transcribe").await;
        assert_eq!(
            running
                .client
                .delete(format!("{}/voice/model", running.url))
                .send()
                .await
                .unwrap()
                .status(),
            409
        );
        fs::remove_file(hold).unwrap();
        let text: Value = response.await.unwrap().unwrap().json().await.unwrap();
        assert_eq!(text, json!({"text":"Fixture transcription"}));
        running.phase("unloaded").await;
        assert!(running.service.engine.lock().await.is_none());
        #[cfg(unix)]
        running.worker_exited().await;
        let warm = running.warm(json!({"idleUnload":"sec15"})).await;
        running.phase("ready").await;
        running
            .warm(json!({"lease":warm["lease"],"release":true}))
            .await;
        *running.service.last_activity.lock().unwrap() = Instant::now() - Duration::from_secs(16);
        running.service.unload_if_idle(false).await;
        assert_eq!(running.status().await["phase"], "unloaded");
    }
    #[tokio::test]
    async fn disconnecting_an_inflight_clip_terminates_its_worker_before_the_next_clip() {
        use tokio::io::AsyncWriteExt;
        let running = Running::new().await;
        let warm = running.warm(json!({})).await;
        running.phase("ready").await;
        running
            .warm(json!({"lease":warm["lease"],"release":true}))
            .await;
        let hold = running.folder.path().join("transcribe.hold");
        fs::write(&hold, b"").unwrap();
        let body = "--audio\r\nContent-Disposition: form-data; name=\"file\"; filename=\"clip.webm\"\r\n\r\naudio\r\n--audio--\r\n";
        let address = running.url.trim_start_matches("http://");
        let mut connection = tokio::net::TcpStream::connect(address).await.unwrap();
        let request = format!("POST /v1/audio/transcriptions HTTP/1.1\r\nHost: {address}\r\nContent-Type: multipart/form-data; boundary=audio\r\nContent-Length: {}\r\n\r\n{body}",body.len());
        connection.write_all(request.as_bytes()).await.unwrap();
        running.entered("transcribe").await;
        let previous_pid = fs::read_to_string(running.folder.path().join("worker.pid")).unwrap();
        drop(connection);
        running.phase("unloaded").await;
        #[cfg(unix)]
        running.worker_exited().await;
        fs::remove_file(hold).unwrap();
        let next: Value = running
            .client
            .post(format!("{}/v1/audio/transcriptions", running.url))
            .header("content-type", "multipart/form-data; boundary=audio")
            .body(body)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(next, json!({"text":"Fixture transcription"}));
        assert_ne!(
            fs::read_to_string(running.folder.path().join("worker.pid")).unwrap(),
            previous_pid
        );
    }
}
