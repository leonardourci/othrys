#[cfg(feature = "engine")]
const USAGE: &str = "Local speech-to-text. Audio is only kept in memory.

Usage:
  othrys-voice-server [--port <0-65535>]     Serve the HTTP API on 127.0.0.1
  othrys-voice-server status                 Say whether the speech model is downloaded
  othrys-voice-server download               Download the speech model
  othrys-voice-server transcribe <file>      Print what a recording says

Options:
  --language <code>                 The language spoken, such as en; detected when left out
  --json                            Print the answer of a command as JSON
  --exit-without-clients <seconds>  Stop serving once nothing has listened to /voice/events for that long
  --version                         Print the version";

#[cfg(feature = "engine")]
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    use othrys_voice_server::commands;
    use std::{future::IntoFuture, io::Write, num::NonZeroU64, time::Duration};
    let args: Vec<String> = std::env::args().collect();
    if args
        .iter()
        .any(|argument| argument == "--help" || argument == "-h")
    {
        println!("{USAGE}");
        return Ok(());
    }
    if args.iter().any(|argument| argument == "--version") {
        println!("othrys-voice-server {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    if args.get(1).map(String::as_str) == Some("--engine-worker") {
        return othrys_voice_server::engine::worker(std::path::Path::new(
            args.get(2)
                .ok_or_else(|| anyhow::anyhow!("model path required"))?,
        ));
    }
    if args
        .get(1)
        .is_some_and(|name| commands::NAMES.contains(&name.as_str()))
    {
        std::process::exit(if commands::run(&args[1..]).await { 0 } else { 1 });
    }
    let value = |name: &str| {
        args.windows(2)
            .find(|pair| pair[0] == name)
            .map(|pair| pair[1].as_str())
    };
    let port: u16 = value("--port").unwrap_or("0").parse()?;
    let exit_without_clients = value("--exit-without-clients")
        .map(str::parse::<NonZeroU64>)
        .transpose()?
        .map(|seconds| Duration::from_secs(seconds.get()));
    if args.last().map(String::as_str) == Some("--exit-without-clients") {
        anyhow::bail!("--exit-without-clients requires a number of seconds");
    }
    let service =
        othrys_voice_server::service::Service::new(othrys_voice_server::cache::Cache::standard()?);
    let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).await?;
    println!(
        "{}",
        serde_json::json!({"url":format!("http://{}",listener.local_addr()?)})
    );
    std::io::stdout().flush()?;
    let router = othrys_voice_server::service::router(service.clone());
    let server = axum::serve(listener, router).into_future();
    match exit_without_clients {
        Some(limit) => tokio::select! {
            result = server => result?,
            () = service.abandoned(limit) => {}
        },
        None => server.await?,
    }
    Ok(())
}

#[cfg(not(feature = "engine"))]
fn main() {
    eprintln!("Build with the engine feature to run the voice server.");
    std::process::exit(1);
}
