## New

- **Voice without the page.** The voice server alone can now transcribe a file: `othrys-voice-server transcribe recording.wav`. No microphone, no small talk.

## Improved

Nothing.

## Fixed

Nothing.

## Upgrade notes

Nothing.

## For agents

- `othrys voice status` says whether voice is installed; `othrys voice install` downloads what is missing, 2.35 GB. Install only when the owner asks.
- `othrys-voice-server` answers `status`, `download`, `transcribe <file>` and `logs`, with `--json`. Alone, it keeps seven days of logs in `~/.othrys-voice-server/logs`.

## Internal

Nothing.
