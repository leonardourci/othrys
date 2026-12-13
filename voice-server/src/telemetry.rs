use serde::Serialize;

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

pub fn emit(event: Event) {
    if let Ok(line) = serde_json::to_string(&event) {
        eprintln!("{line}");
    }
}
