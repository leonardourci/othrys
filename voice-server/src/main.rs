#[cfg(feature = "engine")]
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    use std::{
        future::IntoFuture,
        io::{Read, Write},
        num::NonZeroU64,
        time::Duration,
    };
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
    if args.iter().any(|value| value == "--parent-stdin") {
        std::thread::spawn(|| {
            let mut buffer = [0; 1];
            loop {
                match std::io::stdin().read(&mut buffer) {
                    Ok(0) | Err(_) => std::process::exit(0),
                    Ok(_) => {}
                }
            }
        });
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
