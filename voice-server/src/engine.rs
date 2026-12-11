use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    io::{Read, Write},
    path::Path,
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, ChildStdin, ChildStdout, Command},
};

pub const MAX_AUDIO_BYTES: usize = 64 * 1024 * 1024;
const MAX_RESPONSE_BYTES: usize = 1024 * 1024;
const LOAD_TIMEOUT: Duration = Duration::from_secs(60);
const RUN_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Serialize, Deserialize)]
struct Request {
    language: Option<String>,
}
#[derive(Serialize, Deserialize)]
struct Response {
    text: Option<String>,
    error: Option<String>,
}

pub struct Engine {
    _child: Child,
    input: ChildStdin,
    output: ChildStdout,
}

impl Engine {
    pub async fn load(path: &Path) -> Result<Self> {
        let mut child = Command::new(std::env::current_exe()?)
            .arg("--engine-worker")
            .arg(path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()?;
        let input = child.stdin.take().context("worker stdin missing")?;
        let output = child.stdout.take().context("worker stdout missing")?;
        let mut engine = Self {
            _child: child,
            input,
            output,
        };
        let response = tokio::time::timeout(LOAD_TIMEOUT, engine.read()).await??;
        if response.error.is_some() {
            bail!("model could not be loaded")
        }
        Ok(engine)
    }

    async fn read(&mut self) -> Result<Response> {
        let size = self.output.read_u32_le().await? as usize;
        if size > MAX_RESPONSE_BYTES {
            bail!("invalid engine response")
        }
        let mut bytes = vec![0; size];
        self.output.read_exact(&mut bytes).await?;
        Ok(serde_json::from_slice(&bytes)?)
    }

    pub async fn transcribe(&mut self, audio: &[u8], language: Option<String>) -> Result<String> {
        let request = serde_json::to_vec(&Request { language })?;
        let response = tokio::time::timeout(RUN_TIMEOUT, async {
            self.input.write_u32_le(request.len() as u32).await?;
            self.input.write_all(&request).await?;
            self.input.write_u32_le(audio.len() as u32).await?;
            self.input.write_all(audio).await?;
            self.input.flush().await?;
            self.read().await
        })
        .await??;
        if let Some(error) = response.error {
            bail!("{error}")
        }
        response.text.context("engine returned no text")
    }
}

pub fn worker(path: &Path) -> Result<()> {
    let mut output = protocol_output()?;
    transcribe_cpp::disable_logging();
    transcribe_cpp::init_backends_default()?;
    let model = match transcribe_cpp::Model::load(path) {
        Ok(model) => model,
        Err(_) => {
            send(
                &mut output,
                Response {
                    text: None,
                    error: Some("model load failed".into()),
                },
            )?;
            std::process::exit(1);
        }
    };
    let mut session = model.session()?;
    send(
        &mut output,
        Response {
            text: None,
            error: None,
        },
    )?;
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let mut input = std::io::stdin().lock();
        loop {
            let message = read_request(&mut input);
            let Ok(message) = message else {
                std::process::exit(0);
            };
            if sender.send(message).is_err() {
                std::process::exit(0);
            }
        }
    });
    for (request, audio) in receiver {
        let result = crate::audio::decode(audio).and_then(|pcm| {
            let options = transcribe_cpp::RunOptions {
                language: request.language,
                timestamps: transcribe_cpp::TimestampKind::None,
                ..Default::default()
            };
            Ok(session.run(&pcm, &options)?.text)
        });
        let response = match result {
            Ok(text) => Response {
                text: Some(text),
                error: None,
            },
            Err(_) => Response {
                text: None,
                error: Some("audio could not be transcribed".into()),
            },
        };
        send(&mut output, response)?;
    }
    std::process::exit(0)
}

fn read_request(input: &mut impl Read) -> Result<(Request, Vec<u8>)> {
    let mut word = [0; 4];
    input.read_exact(&mut word)?;
    let size = u32::from_le_bytes(word) as usize;
    if size > 4096 {
        bail!("invalid request")
    }
    let mut json = vec![0; size];
    input.read_exact(&mut json)?;
    let request = serde_json::from_slice(&json)?;
    input.read_exact(&mut word)?;
    let size = u32::from_le_bytes(word) as usize;
    if size > MAX_AUDIO_BYTES {
        bail!("audio too large")
    }
    let mut audio = vec![0; size];
    input.read_exact(&mut audio)?;
    Ok((request, audio))
}

fn send(output: &mut impl Write, response: Response) -> Result<()> {
    let bytes = serde_json::to_vec(&response)?;
    output.write_all(&(bytes.len() as u32).to_le_bytes())?;
    output.write_all(&bytes)?;
    output.flush()?;
    Ok(())
}

#[cfg(unix)]
fn protocol_output() -> Result<std::fs::File> {
    use std::os::fd::{AsRawFd, FromRawFd};
    let null = std::fs::OpenOptions::new().write(true).open("/dev/null")?;
    // Preserve the pipe before native libraries can print to either standard stream.
    unsafe {
        let descriptor = libc::dup(libc::STDOUT_FILENO);
        if descriptor < 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        if libc::dup2(null.as_raw_fd(), libc::STDOUT_FILENO) < 0
            || libc::dup2(null.as_raw_fd(), libc::STDERR_FILENO) < 0
        {
            libc::close(descriptor);
            return Err(std::io::Error::last_os_error().into());
        }
        Ok(std::fs::File::from_raw_fd(descriptor))
    }
}

#[cfg(not(unix))]
fn protocol_output() -> Result<std::io::Stdout> {
    Ok(std::io::stdout())
}
