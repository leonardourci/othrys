#[cfg(feature = "engine")]
const USAGE: &str = "Local speech-to-text. Audio is only kept in memory.

Usage:
  othrys-voice-server [--port <0-65535>]     Serve the HTTP API on 127.0.0.1
  othrys-voice-server status                 Say whether the speech model is downloaded
  othrys-voice-server download               Download the speech model
  othrys-voice-server transcribe <file>      Print what a recording says
  othrys-voice-server logs                   Print the log, one JSON line per event

Options:
  --language <code>                 The language spoken, such as en; detected when left out
  --json                            Print the answer of a command as JSON
  --exit-without-clients <seconds>  Stop serving once nothing has listened to /voice/events for that long
  --no-log-files                    Serve without keeping log files, for an app that keeps the lines of /voice/events
  --version                         Print the version";

#[cfg(feature = "engine")]
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    use othrys_voice_server::{
        cache::Cache,
        commands,
        log_files::LogFiles,
        service::{router, Service},
        telemetry::Events,
    };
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
        let worked = commands::run(&args[1..]).await;
        std::process::exit(if worked { 0 } else { 1 });
    }
    if let Some(unknown) = args.get(1).filter(|name| !name.starts_with('-')) {
        eprintln!("Unknown command: {unknown}\n\n{USAGE}");
        std::process::exit(2);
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
    let files = if args.iter().any(|argument| argument == "--no-log-files") {
        None
    } else {
        LogFiles::standard()
    };
    let service = Service::new(Cache::standard()?, Events::for_a_server(files));
    let stop = asked_to_stop()?;
    let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).await?;
    println!(
        "{}",
        serde_json::json!({"url":format!("http://{}",listener.local_addr()?)})
    );
    std::io::stdout().flush()?;
    let server = axum::serve(listener, router(service.clone())).into_future();
    service.started();
    let limit = exit_without_clients.unwrap_or(Duration::MAX);
    let reason = tokio::select! {
        result = server => {
            result?;
            "closed"
        }
        () = service.abandoned(limit) => "no_clients",
        () = stop => "signal",
    };
    service.stopped(reason);
    tokio::time::sleep(LAST_LINE_TIME).await;
    std::process::exit(0)
}

#[cfg(feature = "engine")]
const LAST_LINE_TIME: std::time::Duration = std::time::Duration::from_millis(100);

#[cfg(feature = "engine")]
fn asked_to_stop() -> std::io::Result<impl std::future::Future<Output = ()>> {
    #[cfg(unix)]
    let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())?;
    Ok(async move {
        #[cfg(unix)]
        {
            tokio::select! {
                _ = tokio::signal::ctrl_c() => {}
                _ = terminate.recv() => {}
            }
        }
        #[cfg(not(unix))]
        {
            let _ = tokio::signal::ctrl_c().await;
        }
    })
}

#[cfg(not(feature = "engine"))]
fn main() {
    eprintln!("Build with the engine feature to run the voice server.");
    std::process::exit(1);
}
