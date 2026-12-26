# Othrys voice server

A separate local speech-to-text program using the same `transcribe-cpp` engine as Handy. Othrys starts it when voice input is used, as a process of its own that keeps running through Othrys restarts; a custom transcription server can replace it through `global.voice.serverUrl` in `settings.json`. The HTTP supervisor stays running while an isolated engine process loads and unloads the model.

Cohere Transcribe 2 Q8 is the only bundled catalog entry. Its 2,352,361,856-byte GGUF downloads from Hugging Face on demand, after confirmation in the UI. Weights stay in the standard shared Hugging Face cache, honoring `HF_HUB_CACHE` and `HF_HOME`; the default is `~/.cache/huggingface/hub`. An existing Handy download is reused. Neither builds nor app bundles contain model weights.

Audio is decoded and resampled to 16 kHz mono in memory. There are no audio files, transcript logs or transcription history. Browser WebM/Opus and MP4/AAC are supported. The native worker's standard output and error are suppressed; only its private framed result pipe carries text back to the HTTP server. A canceled native request discards its worker so responses cannot cross between recordings.

## Use it without Othrys

The program needs nothing from Othrys. Download the file for your system from the [latest release](https://github.com/leonardourci/othrys/releases/latest): `othrys-voice-server-<version>-` followed by `macos-arm64`, `macos-x64`, `linux-arm64`, `linux-x64` or `windows-x64.exe`. The commands below need a release newer than 0.5.0. On a Mac with Apple silicon, with the release's version in the first line:

```sh
version=<version>
curl -fL -o othrys-voice-server "https://github.com/leonardourci/othrys/releases/download/v$version/othrys-voice-server-$version-macos-arm64"
chmod +x othrys-voice-server
./othrys-voice-server download
./othrys-voice-server transcribe recording.wav
```

`download` fetches the speech model once (2.35 GB) and continues where it stopped when you run it again. `transcribe` reads WebM, MP4, Ogg, FLAC, MP3 or WAV; `--language en` names the language, which is detected otherwise. `status` says whether the model is there, and `logs` prints what the program did, one JSON line per event. Every command takes `--json` for scripts and agents, and then answers a failure as `{"error":"..."}` with exit code 1.

Each `transcribe` loads the model again. To keep it loaded, or to use it from another program, start the server:

```sh
./othrys-voice-server --port 8080
```

It prints `{"url":"http://127.0.0.1:8080"}` when it is ready. Send it a recording:

```sh
curl http://127.0.0.1:8080/v1/audio/transcriptions -F file=@recording.wav -F language=en
```

Leave `language` out to have it detected. The answer is `{"text":"..."}`. The endpoint has the shape of OpenAI's transcription API, so tools that accept another base URL for it can use `http://127.0.0.1:8080/v1`; the model name is `cohere-transcribe-2.0`.

Stop it with Ctrl+C. Started like this it never exits by itself, and Othrys never stops or replaces it. To use it from Othrys, set `global.voice.serverUrl` to `http://127.0.0.1:8080` in `settings.json`. It listens only on this computer and has no login of its own: any program on the computer can use it, and requests from web pages are refused.

An app that starts the program for itself can pass `--exit-without-clients <seconds>` and keep one `POST /voice/events` request open. The program then exits by itself once nothing has listened for that long, so it is never left behind. With `--no-log-files` it leaves its [log lines](#logs) to that app.

## Build and run

Building requires a stable Rust toolchain, CMake and a C++ compiler. End users of prebuilt releases do not need those tools. Apple builds enable Metal; other builds currently use the CPU backend.

```sh
pnpm voice:build
apps/voice-server/target/release/othrys-voice-server --port 8080
```

The program binds to loopback and prints its listener URL as one JSON line. Othrys starts it on an ephemeral loopback port and forwards recordings through its authenticated address. For a remote program, expose its loopback listener through a reverse proxy restricted to the Othrys host at the network level, for example through Tailscale access controls. Set `global.voice.serverUrl` in `settings.json` to that private base URL. Othrys sends no upstream authorization header. Phones connect only to Othrys.

Run `pnpm voice:test` for native tests. After building the native program, `pnpm build` copies it into the Othrys distribution; release app builds require it. Use an isolated `HF_HUB_CACHE` for experiments that change or delete models. Model deletion removes the shared copy, including the copy Handy uses; the UI asks for confirmation.

## First-use program installation

Desktop releases bundle the matching native executable. Generic Node/UI archives remain platform independent and exclude bundled native executables even when packaged from a checkout that has built one. If no bundled/development executable is present, stable builds read `othrys-voice-<version>.json` directly from their own version-pinned public release download URL, without calling the GitHub API. Canary builds use the existing GitHub CLI login to read a small manifest artifact from the successful `voice-build.yml` main-push run for their exact full commit. Status downloads only metadata; neither path downloads an executable or model until confirmation. One Download action installs the matching macOS arm64/x64, Linux arm64/x64 or Windows x64 program and then asks it to reuse or download Cohere Q8. An unsupported platform reports unavailable with a plain explanation.

Program files live under `<OTHRYS_HOME>/voice/server/<platform>-<architecture>/<sha256>/`, separately from the shared Hugging Face model cache. Stable program downloads resume from a private partial file. Canary programs download through the shared upgrade artifact helper, with macOS arm64/x64, Linux arm64/x64 and Windows x64 artifacts retained for 90 days. Both paths verify the manifest's byte count and SHA256 and publish atomically. Canary installation records bind the executable to the exact application commit; a verified matching cache works offline. Missing login, missing/expired artifacts or an unsupported platform show unavailable with a plain reason, without a local compiler fallback. Installation metadata records its schema/API version and checksum; an invalid program is never selected for execution and can be replaced through Download. No compiler or Python environment is required for a published executable. Windows builds statically link the C runtime.

The Othrys status extension adds optional `server` fields (`installed`, `available`, `phase`, `bytes`, `downloadedBytes`, `version`, `license`, `error`). `model.checked` is false until the program can inspect the model cache. Top-level `downloadedBytes`/`totalBytes` describe the model; `server` describes the program, so clients can sum progress without double counting. Settings keeps one model row, including program installation/error when relevant. Delete removes only the shared model, not the executable.

## Transcription API

`POST /v1/audio/transcriptions` accepts multipart `file`, optional `model` (`cohere-transcribe-2.0`), and optional ISO language code. Omitting `language` uses the model's language detection. It returns `{ "text": "..." }`. Requests are limited to 64 MiB and decoded recordings to ten minutes. Othrys's `/api/voice/transcribe` also accepts its browser UI's `audio` field and normalizes it to `file` upstream.

A custom server only needs the standard transcription endpoint; lifecycle and download extensions are optional. Set `global.voice` in `settings.json`; Settings → Voice exposes model download/delete and idle unload:

```json
{
  "serverUrl": "",
  "model": "cohere-transcribe-2.0",
  "language": "auto",
  "idleUnload": "min5"
}
```

An empty `serverUrl` selects the managed server. Custom addresses are base URLs, for example `http://127.0.0.1:8080`, without the transcription path. A custom server receives the configured model and language; its model management and idle policy stay under its operator's control unless it implements these extensions.

## Lifecycle and download extensions

| Method and path | Behavior |
| --- | --- |
| `GET /voice/status` | Model information (including Apache-2.0 license), installed flag, phase and download byte progress. Othrys sends the saved policy in the `X-Othrys-Idle-Unload` header to its managed server; ordinary status reads never change it. A policy change applies to the loaded model without a recording lease. |
| `POST /voice/warm` | `{}` starts loading in the background and returns a recording lease with status. Renew with `{ "lease": "..." }` while recording. |
| `POST /voice/warm` | `{ "lease": "...", "release": true }` ends recording; add `discard: true` for cancellation. |
| `POST /voice/events` | Stays open and sends one JSON log line per event, first the ones nobody was connected for, up to 1,000. See [Logs](#logs). Blank lines keep a quiet connection open. A client that falls behind is disconnected instead of missing events unnoticed. |
| `POST /voice/download` | Starts or resumes the pinned model download, verifies its size/SHA256 and loads it; status reaches `ready` on success. |
| `DELETE /voice/model` | Cancels a download and deletes the selected cached model. Active recording/transcription refuses deletion. |

Othrys exposes these at `/api/voice/status`, `/api/voice/warm`, `/api/voice/download` and `/api/voice/model`, requiring its installation bearer token. Native extension routes are for the local trusted proxy. A warm response includes `lease`, a normalized `phase` (`missing`, `loading` or `ready`) and nested `status`. Status phases also include `unloaded`, `verifying`, `downloading` and `error`.

Recording leases expire after 60 seconds without renewal; the UI renews every 20 seconds. The idle watcher runs every ten seconds and protects active recordings and transcriptions. Idle options match Handy: never, immediately after transcription/cancellation, 15 seconds, 2/5/10/15 minutes or one hour. Five minutes is the default. Disappearing clients cannot pin a model forever.

Downloads use the pinned Hugging Face revision and SHA256, shared cache locks, resumable `.incomplete` files and atomic publication. Explicit Download repairs a corrupt pinned blob and its pinned snapshot link only after the replacement verifies; unrelated revisions and blobs are preserved. A download becomes the model only once its size and SHA256 match, so an interrupted or corrupt one is never selected. Loading checks the size, not the SHA256: reading 2.35 GB again would hold back the first text after every start. Deletion is scoped to the selected model's snapshot links and blob; other cached models remain intact.

## Logs

Every start, stop, model download, check, load, unload, transcription and failure is one JSON line, in the form [Logging](../../docs/logging.md#a-program-of-its-own) sets for every program Othrys works with: `v`, `at` (UTC), `level`, `source`, `pid` and `operation`, with `ms` for how long it took. No line holds audio, text, paths or error messages; a failure has the step in `action` and its cause in `code`, such as `TIMEOUT`, `HTTP_503`, `IO_NOTFOUND` or `VOICE_ENGINE_FAILED`.

| Operation | Says |
| --- | --- |
| `voice.server.start` · `voice.server.stop` | The version that started (`name`); why it stopped (`action`: `signal`, `no_clients`) and how long it ran |
| `voice.model.download` | The model was downloaded, with its size and how long it took |
| `voice.model.load` · `voice.model.unload` | The model entering memory, with how long it took, and leaving it, with why |
| `voice.transcription` | Seconds of audio, decoding and inference time; a `warn` when it took over two seconds and longer than the recording |
| `voice.error` | A failed `download`, `load` or `transcribe` |

The lines go to standard error and to the client of `/voice/events`. A server started by hand, `download` and `transcribe` also save them in `~/.othrys-voice-server/logs/`, one file per UTC day that only you can read, such as `2026-12-24.jsonl`. Files older than 7 days are deleted. A day's file takes every line up to 2 MB, then only warnings and errors up to 4 MB. `othrys-voice-server logs` prints them as they were saved, oldest first. With `--no-log-files`, which Othrys passes, the server saves nothing. While no client is connected, the program holds the last 1,000 lines in memory and sends them first to the next one, with the time they happened; they are lost if it ends before that. Othrys writes them into its own logs.

## Licenses

This program is Apache-2.0. The [engine and Rust bindings](https://github.com/handy-computer/transcribe.cpp) are MIT. Symphonia is MPL-2.0, and libopus is BSD-3-Clause; their sources and license notices are in the pinned Cargo dependencies. The [Cohere base model](https://huggingface.co/CohereLabs/cohere-transcribe-2.0) and [GGUF conversion](https://huggingface.co/handy-computer/cohere-transcribe-2.0-gguf) declare Apache-2.0. Model weights are downloaded separately, with their license shown before download.

The loopback service rejects browser-origin requests; browsers use the authenticated Othrys pass-through.

Native lifecycle tests require Python 3 for a controlled outer engine fixture. They use a five-byte checksum-verified scratch artifact and never download or load the speech model.
