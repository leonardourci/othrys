use crate::{
    cache::{self, Cache, ModelInfo, MODEL_BYTES, MODEL_ID},
    engine::Engine,
    idle_expired,
};
use anyhow::{Context, Result};
use axum::{
    extract::{DefaultBodyLimit, Multipart, State},
    http::StatusCode,
    routing::{delete, get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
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

pub struct Service {
    cache: Cache,
    engine: AsyncMutex<Option<Engine>>,
    verified: AsyncMutex<Option<(PathBuf, SystemTime)>>,
    progress: Mutex<Progress>,
    leases: Mutex<HashMap<String, Instant>>,
    last_activity: Mutex<Instant>,
    idle_ms: AtomicU64,
    loading: AtomicBool,
    downloading: AtomicBool,
    download: Mutex<Option<JoinHandle<()>>>,
}

struct ActiveEngine {
    engine: Option<Engine>,
    service: Arc<Service>,
}

impl Drop for ActiveEngine {
    fn drop(&mut self) {
        if self.engine.is_some() {
            self.engine.take();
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

impl Service {
    pub fn new(cache: Cache) -> Arc<Self> {
        Arc::new(Self {
            cache,
            engine: AsyncMutex::new(None),
            verified: AsyncMutex::new(None),
            progress: Mutex::new(Progress::default()),
            leases: Mutex::new(HashMap::new()),
            last_activity: Mutex::new(Instant::now()),
            idle_ms: AtomicU64::new(300_000),
            loading: AtomicBool::new(false),
            downloading: AtomicBool::new(false),
            download: Mutex::new(None),
        })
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
            cache::verify_async(path.clone()).await?;
            *verified = Some(identity);
        }
        self.phase("loading", None);
        *engine = Some(Engine::load(&path).await?);
        self.touch();
        self.phase("ready", None);
        Ok(())
    }
    async fn unload_if_idle(&self, discard: bool) {
        let recording = self.recording();
        if recording {
            self.touch();
        }
        let milliseconds = self.idle_ms.load(Ordering::Relaxed);
        let limit = if milliseconds == NEVER {
            None
        } else {
            Some(Duration::from_millis(milliseconds))
        };
        let elapsed = self.last_activity.lock().unwrap().elapsed();
        if milliseconds == 0 && !discard && elapsed < Duration::from_secs(LEASE_SECONDS) {
            return;
        }
        if !idle_expired(elapsed, limit, recording) {
            return;
        }
        if let Ok(mut engine) = self.engine.try_lock() {
            if engine.take().is_some() {
                self.phase("unloaded", None);
            }
        }
    }
}

pub fn router(service: Arc<Service>) -> Router {
    let watcher = service.clone();
    tokio::spawn(async move {
        let mut timer = tokio::time::interval(Duration::from_secs(IDLE_CHECK_SECONDS));
        loop {
            timer.tick().await;
            watcher.unload_if_idle(false).await;
        }
    });
    Router::new()
        .route("/voice/status", get(status))
        .route("/voice/warm", post(warm))
        .route("/voice/download", post(download))
        .route("/voice/model", delete(remove))
        .route("/v1/audio/transcriptions", post(transcribe))
        .layer(DefaultBodyLimit::max(crate::engine::MAX_AUDIO_BYTES))
        .with_state(service)
}

async fn status(State(service): State<Arc<Service>>) -> Result<Json<Status>, Failure> {
    service.status(None).map(Json).map_err(|_| {
        failure(
            StatusCode::SERVICE_UNAVAILABLE,
            "VOICE_UNAVAILABLE",
            "Model cache could not be read.",
        )
    })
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
    if let Some(policy) = input.idle_unload {
        let seconds = match policy.as_str() {
            "never" => NEVER,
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
        service.idle_ms.store(
            if seconds == NEVER {
                NEVER
            } else {
                seconds * 1000
            },
            Ordering::Relaxed,
        );
    }
    service.touch();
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
            .filter(|id| leases.contains_key(id))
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
    if !service.downloading.swap(true, Ordering::SeqCst) {
        service.phase("downloading", None);
        let app = service.clone();
        let task = tokio::spawn(async move {
            let mut engine = app.engine.lock().await;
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
                    if let Ok(modified) = path.metadata().and_then(|info| info.modified()) {
                        *app.verified.lock().await = Some((path, modified));
                    }
                    if app.ensure_loaded(&mut engine).await.is_err() {
                        engine.take();
                        app.phase("error", Some("The downloaded model could not be loaded."));
                    }
                }
                Err(_) => app.phase(
                    "error",
                    Some("Model download failed. Retry to resume, or delete it to start again."),
                ),
            }
            app.downloading.store(false, Ordering::SeqCst);
        });
        *service.download.lock().unwrap() = Some(task);
    }
    status_with_lease(&service, None)
}

async fn remove(State(service): State<Arc<Service>>) -> Result<Json<Status>, Failure> {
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
    engine.take();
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
                if field.text().await.unwrap_or_default() != MODEL_ID {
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
        Ok(text) => {
            if service.idle_ms.load(Ordering::Relaxed) != 0 || service.recording() {
                *engine = active.engine.take();
            }
            Ok(Json(serde_json::json!({"text":text})))
        }
        Err(_) => Err(failure(
            StatusCode::UNPROCESSABLE_ENTITY,
            "TRANSCRIPTION_FAILED",
            "Audio could not be transcribed.",
        )),
    }
}
