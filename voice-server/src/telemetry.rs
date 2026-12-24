use crate::{engine::Metrics, log_file::LogFile};
use serde::Serialize;
use std::{
    collections::VecDeque,
    io::Write,
    sync::Mutex,
    time::{Instant, SystemTime},
};
use tokio::sync::broadcast;

const LIVE_LINES: usize = 64;
const KEPT_LINES: usize = 1000;
const SLOW_MS: f64 = 2000.0;

#[derive(Serialize)]
#[serde(tag = "operation")]
pub enum Event {
    #[serde(rename = "voice.server.start")]
    ServerStart {
        #[serde(rename = "name")]
        version: &'static str,
    },
    #[serde(rename = "voice.server.stop")]
    ServerStop {
        #[serde(rename = "action")]
        reason: &'static str,
        #[serde(rename = "ms")]
        duration_ms: f64,
    },
    #[serde(rename = "voice.model.download.start")]
    DownloadStart,
    #[serde(rename = "voice.model.download.end")]
    DownloadEnd {
        bytes: u64,
        #[serde(rename = "ms")]
        duration_ms: f64,
    },
    #[serde(rename = "voice.model.verify")]
    Verify {
        #[serde(rename = "ms")]
        duration_ms: f64,
    },
    #[serde(rename = "voice.model.load.start")]
    LoadStart,
    #[serde(rename = "voice.model.load.end")]
    LoadEnd {
        #[serde(rename = "ms")]
        duration_ms: f64,
    },
    #[serde(rename = "voice.model.unload")]
    Unload {
        #[serde(rename = "action")]
        reason: &'static str,
    },
    #[serde(rename = "voice.transcription")]
    Transcription {
        #[serde(rename = "audioSeconds")]
        audio_seconds: f64,
        #[serde(rename = "decodeMs")]
        decode_ms: f64,
        #[serde(rename = "inferenceMs")]
        inference_ms: f64,
        #[serde(rename = "ms")]
        duration_ms: f64,
    },
    #[serde(rename = "voice.error")]
    Error {
        #[serde(rename = "action")]
        stage: &'static str,
        code: String,
    },
}

pub fn milliseconds_since(started: Instant) -> f64 {
    started.elapsed().as_secs_f64() * 1000.0
}

impl Event {
    pub fn transcription(metrics: &Metrics) -> Self {
        Self::Transcription {
            audio_seconds: metrics.audio_seconds,
            decode_ms: metrics.decode_ms,
            inference_ms: metrics.inference_ms,
            duration_ms: metrics.decode_ms + metrics.inference_ms,
        }
    }

    /// A transcription that takes longer than its recording is a warning.
    fn level(&self) -> &'static str {
        match self {
            Self::Error { .. } => "error",
            Self::Transcription {
                audio_seconds,
                duration_ms,
                ..
            } if *duration_ms > SLOW_MS && *duration_ms > audio_seconds * 1000.0 => "warn",
            _ => "info",
        }
    }
}

/// Names the cause of a failure without its message, which can hold paths and addresses.
pub fn failure_code(error: &anyhow::Error) -> String {
    for cause in error.chain() {
        if let Some(error) = cause.downcast_ref::<reqwest::Error>() {
            if error.is_timeout() {
                return "TIMEOUT".into();
            }
            if let Some(status) = error.status() {
                return format!("HTTP_{}", status.as_u16());
            }
            return "NETWORK".into();
        }
        if let Some(error) = cause.downcast_ref::<std::io::Error>() {
            return format!("IO_{:?}", error.kind()).to_uppercase();
        }
        if cause.is::<tokio::time::error::Elapsed>() {
            return "TIMEOUT".into();
        }
    }
    "VOICE_ENGINE_FAILED".into()
}

#[derive(Serialize)]
struct Line {
    v: u8,
    at: String,
    level: &'static str,
    source: &'static str,
    pid: u32,
    #[serde(flatten)]
    event: Event,
}

pub struct Events {
    live: broadcast::Sender<String>,
    kept: Mutex<VecDeque<String>>,
    file: Option<LogFile>,
    prints: bool,
}


impl Events {
    fn new(file: Option<LogFile>, prints: bool) -> Self {
        Self {
            live: broadcast::channel(LIVE_LINES).0,
            kept: Mutex::default(),
            file,
            prints,
        }
    }

    /// For an app that starts the server and follows its events.
    pub fn for_an_app() -> Self {
        Self::new(None, true)
    }

    /// For a server someone started by hand.
    pub fn alone() -> Self {
        Self::new(LogFile::standard(), true)
    }

    /// For one command, whose output is its answer.
    pub fn for_a_command() -> Self {
        Self::new(LogFile::standard(), false)
    }

    /// Saves the lines that no client came back for.
    pub fn save_kept(&self) {
        if self.file.is_some() {
            return;
        }
        if let Some(file) = LogFile::standard() {
            for line in self.kept.lock().unwrap().drain(..) {
                let _ = file.append(&line);
            }
        }
    }

    /// Writes one log line, in the form of Othrys's own.
    /// Without a client it is kept for the next one.
    pub fn emit(&self, event: Event) {
        let line = Line {
            v: 1,
            at: humantime::format_rfc3339_millis(SystemTime::now()).to_string(),
            level: event.level(),
            source: "voice-server",
            pid: std::process::id(),
            event,
        };
        let Ok(line) = serde_json::to_string(&line) else {
            return;
        };
        if self.prints {
            let _ = writeln!(std::io::stderr(), "{line}");
        }
        let mut kept = self.kept.lock().unwrap();
        if let Some(file) = &self.file {
            let _ = file.append(&line);
        }
        if self.live.receiver_count() > 0 {
            let _ = self.live.send(line);
            return;
        }
        if kept.len() == KEPT_LINES {
            kept.pop_front();
        }
        kept.push_back(line);
    }

    /// The lines nobody was there for, and every line from now on.
    pub fn subscribe(&self) -> (VecDeque<String>, broadcast::Receiver<String>) {
        let mut kept = self.kept.lock().unwrap();
        (std::mem::take(&mut kept), self.live.subscribe())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyhow::Context;

    fn transcription(audio_seconds: f64, duration_ms: f64) -> Event {
        Event::transcription(&Metrics {
            audio_seconds,
            decode_ms: 1.0,
            inference_ms: duration_ms - 1.0,
        })
    }

    #[test]
    fn lines_wait_for_a_client_in_order_and_then_arrive_live() {
        let events = Events::for_an_app();
        events.emit(Event::LoadStart);
        events.emit(Event::Unload {
            reason: "idle_policy",
        });
        let (kept, mut live) = events.subscribe();
        let kept: Vec<serde_json::Value> = kept
            .iter()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert_eq!(kept[0]["operation"], "voice.model.load.start");
        assert_eq!(kept[1]["action"], "idle_policy");
        assert_eq!(kept[0]["pid"], std::process::id());
        assert!(kept[0]["at"].as_str().unwrap() <= kept[1]["at"].as_str().unwrap());
        events.emit(Event::LoadStart);
        assert!(live.try_recv().unwrap().contains("voice.model.load.start"));
        drop(live);
        events.emit(Event::DownloadStart);
        assert_eq!(events.subscribe().0.len(), 1);
    }

    #[test]
    fn a_transcription_slower_than_its_recording_is_a_warning() {
        assert_eq!(transcription(10.0, 900.0).level(), "info");
        assert_eq!(transcription(1.0, 1900.0).level(), "info");
        assert_eq!(transcription(3.0, 3500.0).level(), "warn");
    }

    #[test]
    fn a_failure_is_named_by_its_cause_and_never_by_its_message() {
        let missing = std::fs::read("/private/recording.wav")
            .context("/private/recording.wav could not be read")
            .unwrap_err();
        assert_eq!(failure_code(&missing), "IO_NOTFOUND");
        assert_eq!(
            failure_code(&anyhow::anyhow!("private words")),
            "VOICE_ENGINE_FAILED"
        );
    }
}
