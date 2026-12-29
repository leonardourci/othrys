# Logging

Othrys writes diagnostic JSON lines for actions and failures. An agent can use them to investigate why something was slow or broken. The standard for separate programs, such as the voice server, is described below.

Logs are only for debugging. They never change Titan data and the page never shows them.

To add or change a line, follow the [write-logs skill](../.agents/skills/write-logs/SKILL.md).

## What gets a line

- An action, when it ends: a command, a turn, a subprocess, a read, a reply sent. One line, with its duration.
- A failure, with what failed and its cause.
- The state of a process, sampled every 30 seconds: memory, CPU, event-loop delay.
- Something that happens many times a second gets a detailed line, or is counted into the next sample.

A line never holds a prompt, a message, a task's title, a credential, a request body, a URL or the text of an error. It holds ids, names, sizes and durations. Some names and stack traces contain local paths, so check a log before you share it.

## Levels

| Level | Means | Written when Logs is |
| --- | --- | --- |
| `info` | an action ended | On (the default) or Detailed |
| `debug` | a line marked `detailed: true` | Detailed |
| `warn` | something went wrong or was much too slow, and the work went on | always |
| `error` | an action failed | always |

## A line

```json
{"v":1,"at":"2026-12-24T18:52:55.827Z","level":"info","startedAt":"2026-12-24T18:52:54.032Z","source":"server","pid":4120,"requestId":"fee92ba0-b4ce-4206-9dcf-47d47cc5068d","operation":"command.cli","name":"task create","actor":"cli","titanId":"default","exitCode":0,"bytes":497,"ms":1795,"rss":412000000}
```

| Field | Holds |
| --- | --- |
| `v` | the version of the format, `1` |
| `at` | when it was written, in UTC. For an action, that is its end |
| `level` | one of the four above |
| `source` | `server` or `web`, the page |
| `operation` | what happened |
| `name` | which one: the command, the tool, the kind of message. `debug performance` groups by `operation` and `name` |
| `exitCode`, `code` | on a command: how it ended, and the error code when it was refused, such as `NOT_FOUND` |
| `ms`, `startedAt` | how long the action took, and `at` minus that |
| `pid`, `rss` | on server lines, the process and its memory. Detailed lines leave `rss` out |
| `tab` | on page lines, the browser tab |
| `error` | on a failure: its kind, a fingerprint of its message, where in the code it happened, its `code` and its causes |

The other fields are ids, sizes and counts. `LogFields` in the server's `core/log-line.ts` lists every one. A field that is not listed there is dropped, and a text is cut at 200 characters.

## Follow one action

| Id | Joins |
| --- | --- |
| `titanId`, `taskId`, `sessionId` | everything about one Titan, task or agent session. Titan's own chat has the task id `$titan` |
| `messageId` | an owner message in the page (`page.send-ack`, `page.send-turn`) and in the server (`message.hops`) |
| `correlationId` | the steps of one longer action: a message Titan's agent took, a helper batch, a startup |
| `requestId` | the lines written while one HTTP request was open |
| `operationId` | a failure and its failed retry. Every warning and error has one |

Two things have no id to follow. `exec` lines, one per subprocess, do not name their task. Othrys sends no id to the programs it starts, so match their lines by time and `provider`.

## Where the lines are

They are in `logs/<UTC date>.jsonl` in the Othrys home, `~/.othrys` unless `OTHRYS_HOME` is set. `othrys logs` shows the folder, the settings and the files, and `othrys logs clean` deletes them.

Othrys keeps 7 days and 500 MB, and deletes the oldest days first. `logs`, `logDays` and `logMaxMB` in `settings.json` change the level and both limits. Today's file is never deleted for its size: once the limit is reached it takes only warnings and errors, up to twice the room that was left.

Only the server writes there. `service.log` in the home holds what the installed service prints itself, such as its start message or a crash.

## Read them

`othrys debug performance` answers most questions: for the last hour, how often each action ran, its typical and worst duration, its failures, memory over time and the slowest actions. `--since`, `--until`, `--operation <prefix>` and `--titan` narrow it.

`othrys debug timeline --task <task>` puts a task's saved events and its warnings and errors in one list.

For the rest, use `jq` in the logs folder:

```sh
cd "${OTHRYS_HOME:-$HOME/.othrys}/logs"
```

What took over two seconds in the last hour?

```sh
jq -Rc 'fromjson? | select(.at > (now - 3600 | todate) and .ms > 2000 and .operation != "process") | {at, operation, name, ms, taskId}' *.jsonl
```

Why was it slow at that moment? This lists logged actions whose recorded duration includes that time. A `loop.freeze` line means the server itself stood still, and for a stop above a second its `stacks` say where. When its `cpuMs` is far below its `ms`, the server did not work but waited, for the processor or for memory. Use a UTC timestamp with milliseconds and `Z`.

```sh
jq -Rc --arg t 2026-12-24T18:57:00.000Z 'fromjson? | select(.startedAt != null and .startedAt <= $t and .at >= $t and .ms != null) | {operation, name, ms, taskId, stacks}' *.jsonl
```

What failed in the last hour, most often first?

```sh
jq -Rr 'fromjson? | select(.at > (now - 3600 | todate) and (.level == "error" or .level == "warn")) | "\(.level) \(.operation) \(.name // "") \(.code // .error.code // "")"' *.jsonl | sort | uniq -c | sort -rn
```

Everything of one task, by its full id? For one Titan, use `.titanId` instead.

```sh
jq -Rc --arg id task-… 'fromjson? | select(.taskId == $id)' *.jsonl
```

`fromjson?` skips a line that is still being written. Name one day's file instead of `*.jsonl` for a faster answer.

## A program of its own

A program that also works without Othrys, such as `othrys-vitals` or the voice server, shares no logging code with it. This section defines the standard for those programs and their integration with Othrys. The rules above for what gets a line, and what never does, apply to them too.

### Its lines

One JSON object per line, at most 4,096 characters, starting with `v` and then `at`, because readers skip lines by time before they parse them.

```json
{"v":1,"at":"2026-12-24T18:45:00.120Z","level":"error","source":"voice-server","pid":5310,"operation":"voice.error","action":"download","code":"HTTP_503"}
```

| Field | Rule |
| --- | --- |
| `v` | `1` |
| `at` | when it happened, in UTC with milliseconds and a `Z` |
| `level` | `info`, `warn` or `error` |
| `source` | the program's name |
| `pid` | its own process id |
| `operation` | `<program>.<what>`, in lower case with dots |
| `ms` | on an action that took time, from a clock that never jumps |
| `action` | the step, or the reason: lower-case letters and `_`, up to 32 |
| `code` | on a failure, its cause: capital letters, digits and `_`, up to 64, such as `TIMEOUT`, `HTTP_503` or `IO_NOTFOUND`. Never the error's message |

For anything else, use the name `LogFields` already has, such as `name` or `bytes`.

It writes a line for its start, with its version in `name`; its stop, with the reason and how long it ran; each action that changes something; each failure; and a `warn` for an action that was much too slow. A successful read gets none, and neither does a regular measurement. A source that stopped answering gets one line when it stops and one when it is back, not one per try.

### Alone

A program that a person or the login service started keeps its own files:

- They are in `~/.<program>/logs/<UTC date>.jsonl`, for example `~/.othrys-vitals/logs/2026-12-24.jsonl`. Only their owner can read them.
- It keeps 7 days. It deletes older files when it starts and when a new day begins.
- A day's file takes every line up to 2 MB, then only warnings and errors up to 4 MB.
- `<program> logs` prints the lines as they were saved, oldest first, so the `jq` lines above work on them.
- Its README names the folder and the limits.

### Together with Othrys

A program that Othrys started writes no files. Othrys passes it `--no-log-files` and keeps its lines:

- The program answers one request that stays open, with one line per event as it happens and a blank line at least every 30 seconds. While nobody is connected it holds the last 1,000 lines in memory and sends them first to the next client. They are lost if it ends before that.
- Othrys checks every line, because it comes from another program. It drops an operation it does not know and a field with the wrong shape, then writes the rest with `logAt`, at the line's own time. A new operation or field has to be added there and in `LogFields` too.
- In Othrys's file, `provider` names the program and `source` is `server`, since Othrys wrote the line. `level`, `pid` and `ms` stay the program's. `rss` is Othrys's own. Othrys adds `startedAt`, and an `operationId` to a warning or error.
- The Logs setting and the limits of Othrys then apply.
- Othrys writes its own lines for what it does with the program: installing, updating, finding, replacing and stopping it.
