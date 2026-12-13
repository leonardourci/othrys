#[cfg(feature = "engine")]
#[tokio::main]
async fn main() -> anyhow::Result<()> {
    use std::io::{Read, Write};
    let args: Vec<String> = std::env::args().collect();
    if args
        .iter()
        .any(|argument| argument == "--help" || argument == "-h")
    {
        println!("Usage: othrys-voice-server [--port <0-65535>]\n\nLocal speech-to-text HTTP server. Models download on demand to the Hugging Face cache.\nAudio is kept only in request memory. The listener binds to 127.0.0.1.");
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
    let port: u16 = args
        .windows(2)
        .find(|pair| pair[0] == "--port")
        .map(|pair| pair[1].parse())
        .transpose()?
        .unwrap_or(0);
    let service =
        othrys_voice_server::service::Service::new(othrys_voice_server::cache::Cache::standard()?);
    let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).await?;
    println!(
        "{}",
        serde_json::json!({"url":format!("http://{}",listener.local_addr()?)})
    );
    std::io::stdout().flush()?;
    axum::serve(listener, othrys_voice_server::service::router(service)).await?;
    Ok(())
}

#[cfg(not(feature = "engine"))]
fn main() {
    eprintln!("Build with the engine feature to run the voice server.");
    std::process::exit(1);
}
