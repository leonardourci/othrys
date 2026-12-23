use serde::Serialize;
use std::io::Write;
use tokio::sync::broadcast;

const BACKLOG: usize = 64;

#[derive(Serialize)]
#[serde(tag = "operation")]
pub enum Event {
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
    },
    #[serde(rename = "voice.error")]
    Error {
        #[serde(rename = "action")]
        stage: &'static str,
    },
}

pub struct Events(broadcast::Sender<String>);

impl Default for Events {
    fn default() -> Self {
        Self(broadcast::channel(BACKLOG).0)
    }
}

impl Events {
    /// Prints the event and sends it to every client. Nobody has to be reading either.
    pub fn emit(&self, event: Event) {
        if let Ok(line) = serde_json::to_string(&event) {
            let _ = writeln!(std::io::stderr(), "{line}");
            let _ = self.0.send(line);
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<String> {
        self.0.subscribe()
    }
}
