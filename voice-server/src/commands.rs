use crate::{
    cache::Cache,
    engine::{Engine, MAX_AUDIO_BYTES},
};
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU64, Ordering};

pub const NAMES: [&str; 3] = ["status", "download", "transcribe"];

struct Answer {
    text: String,
    json: Value,
}

/// Runs one command and prints its answer. Returns whether it worked.
pub async fn run(arguments: &[String]) -> bool {
    let as_json = arguments.iter().any(|argument| argument == "--json");
    match answer(arguments).await {
        Ok(answer) if as_json => println!("{}", answer.json),
        Ok(answer) => println!("{}", answer.text),
        Err(error) => {
            if as_json {
                println!("{}", json!({"error": error.to_string()}));
            } else {
                eprintln!("{error}");
            }
            return false;
        }
    }
    true
}

async fn answer(arguments: &[String]) -> Result<Answer> {
    let (command, options) = arguments.split_first().context("a command is required")?;
    let mut file = None;
    let mut language = None;
    let mut options = options.iter();
    while let Some(option) = options.next() {
        match option.as_str() {
            "--json" => {}
            "--language" if command == "transcribe" => {
                language = Some(
                    options
                        .next()
                        .context("--language requires a language code, such as en")?
                        .clone(),
                );
            }
            value if value.starts_with('-') => bail!("{command} has no option {value}"),
            value => {
                ensure!(
                    command == "transcribe" && file.is_none(),
                    "{command} does not take {value}"
                );
                file = Some(value);
            }
        }
    }
    let cache = Cache::standard()?;
    match command.as_str() {
        "download" => {
            download(&cache).await?;
            status(&cache)
        }
        "transcribe" => {
            let file = file.context("Name the recording to transcribe")?;
            transcribe(&cache, file, language).await
        }
        _ => status(&cache),
    }
}

fn status(cache: &Cache) -> Result<Answer> {
    let model = cache.info()?;
    let state = if model.installed {
        "downloaded".to_owned()
    } else {
        format!(
            "not downloaded, {:.2} GB; run othrys-voice-server download",
            model.bytes as f64 / 1e9
        )
    };
    Ok(Answer {
        text: format!("{}: {state}", model.name),
        json: json!({"version": env!("CARGO_PKG_VERSION"), "model": model}),
    })
}

async fn download(cache: &Cache) -> Result<()> {
    let total = cache.info()?.bytes;
    let shown = AtomicU64::new(u64::MAX);
    cache
        .download(|bytes, phase| {
            let percent = bytes * 100 / total;
            if shown.swap(percent, Ordering::Relaxed) != percent {
                eprintln!("{phase} {percent}%");
            }
        })
        .await?;
    Ok(())
}

async fn transcribe(cache: &Cache, file: &str, language: Option<String>) -> Result<Answer> {
    let audio = tokio::fs::read(file)
        .await
        .with_context(|| format!("{file} could not be read"))?;
    ensure!(!audio.is_empty(), "{file} is empty");
    ensure!(
        audio.len() <= MAX_AUDIO_BYTES,
        "{file} is larger than {} MiB",
        MAX_AUDIO_BYTES / 1024 / 1024
    );
    let model = cache
        .path()?
        .context("The model is not downloaded; run othrys-voice-server download")?;
    let text = Engine::load(&model)
        .await?
        .transcribe(&audio, language)
        .await?
        .text;
    Ok(Answer {
        json: json!({"text": text}),
        text,
    })
}
