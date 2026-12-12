use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    io::{Read, Write},
    path::Path,
    process::Stdio,
    time::{Duration, Instant},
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
    #[serde(flatten)]
    metrics: Option<Metrics>,
}

#[derive(Serialize, Deserialize)]
pub struct Metrics {
    pub audio_seconds: f64,
    pub decode_ms: f64,
    pub inference_ms: f64,
}
pub struct Transcription {
    pub text: String,
    pub metrics: Option<Metrics>,
}

pub struct Engine {
    _child: Child,
    input: ChildStdin,
    output: ChildStdout,
}

impl Engine {
    pub async fn load(path: &Path) -> Result<Self> {
        let mut command = Command::new(std::env::current_exe()?);
        command.arg("--engine-worker").arg(path);
        Self::start(command).await
    }

    pub(crate) async fn start(mut command: Command) -> Result<Self> {
        #[cfg(windows)]
        command.creation_flags(0x08000000);
        let mut child = command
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

    pub async fn transcribe(
        &mut self,
        audio: &[u8],
        language: Option<String>,
    ) -> Result<Transcription> {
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
        Ok(Transcription {
            text: response.text.context("engine returned no text")?,
            metrics: response.metrics,
        })
    }
}

pub fn worker(path: &Path) -> Result<()> {
    let mut output = protocol_output()?;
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
                    metrics: None,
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
            metrics: None,
        },
    )?;
    for (request, audio) in receiver {
        let decode_start = Instant::now();
        let result = crate::audio::decode(audio).and_then(|pcm| {
            let decode_ms = decode_start.elapsed().as_secs_f64() * 1000.0;
            let audio_seconds = pcm.len() as f64 / crate::audio::RATE as f64;
            let inference_start = Instant::now();
            let options = transcribe_cpp::RunOptions {
                language: request.language,
                timestamps: transcribe_cpp::TimestampKind::None,
                ..Default::default()
            };
            let text = session.run(&pcm, &options)?.text;
            Ok((
                text,
                Metrics {
                    audio_seconds,
                    decode_ms,
                    inference_ms: inference_start.elapsed().as_secs_f64() * 1000.0,
                },
            ))
        });
        let response = match result {
            Ok((text, metrics)) => Response {
                text: Some(text),
                error: None,
                metrics: Some(metrics),
            },
            Err(_) => Response {
                text: None,
                error: Some("audio could not be transcribed".into()),
                metrics: None,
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

#[cfg(windows)]
fn protocol_output() -> Result<std::fs::File> {
    use std::os::windows::io::AsHandle;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn SetStdHandle(kind: u32, handle: *mut std::ffi::c_void) -> i32;
    }
    let output = std::fs::File::from(std::io::stdout().as_handle().try_clone_to_owned()?);
    unsafe {
        let null = libc::open(c"NUL".as_ptr(), libc::O_WRONLY | libc::O_BINARY);
        if null < 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        let redirected = libc::dup2(null, 1) == 0 && libc::dup2(null, 2) == 0;
        libc::close(null);
        if !redirected {
            return Err(std::io::Error::last_os_error().into());
        }
        if SetStdHandle(-11i32 as u32, libc::get_osfhandle(1) as *mut _) == 0
            || SetStdHandle(-12i32 as u32, libc::get_osfhandle(2) as *mut _) == 0
        {
            return Err(std::io::Error::last_os_error().into());
        }
    }
    Ok(output)
}
