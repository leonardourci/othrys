#[cfg(feature = "engine")]
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    use std::{future::IntoFuture, io::Write, num::NonZeroU64, time::Duration};
    let args: Vec<String> = std::env::args().collect();
    if args
        .iter()
        .any(|argument| argument == "--help" || argument == "-h")
    {
        println!("Usage: othrys-voice-server [--port <0-65535>] [--exit-without-clients <seconds>]\n\nLocal speech-to-text HTTP server. Models download on demand to the Hugging Face cache.\nAudio is kept only in request memory. The listener binds to 127.0.0.1.\nWith --exit-without-clients, it exits once nothing has listened to /voice/events for that long.");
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
    let stop = asked_to_stop()?;
    let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).await?;
    println!(
        "{}",
        serde_json::json!({"url":format!("http://{}",listener.local_addr()?)})
    );
    std::io::stdout().flush()?;
    let router = othrys_voice_server::service::router(service.clone());
    let server = axum::serve(listener, router).into_future();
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
