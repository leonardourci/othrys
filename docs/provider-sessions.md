# Provider sessions

Claude Code, Codex and [Pi](#pi) run under `othrys serve`. Stopping the server ends their running turns; so does restarting it, except for agents in [the runner](#the-runner). The next start resumes a worker's cut turn. When the worker's transcript shows nothing of that turn, because the agent was stopped before it wrote its input down, Othrys sends the brief or the message it had delivered again; otherwise it only tells the worker to go on. A transcript that cannot be read counts as complete, and the log names it (`turn.input-check`).

While a sent message waits for an idle, open session to begin its turn, the page shows “Waiting for Claude…” or “Waiting for Codex…”. The page shows “Starting…” while a new session starts or an ended or interrupted session reopens.

`Provider.open` returns a `HostedSession`. Its one `run` binds application input, starts the agent and returns its events; `close` shuts the session down, and `snapshot` supplies current work and the latest complete terminal outcome.

The rest of the server never holds a provider's session itself. It opens every session through `apps/server/runner/`: `sessions.ts`, the runner's side, holds the provider sessions, and `client.ts`, Othrys's side, returns a `HostedSession` that sends its calls and receives its events as the plain JSON frames of `frames.ts`. `local.ts` joins both sides inside the server process. With the setting `agentsInRunner`, off by default and read at start, every session, of Titan, a worker or the routine helper, runs in a [process of its own](#the-runner) instead. An input stays with Othrys until the agent can take it (`next`), so Stop, pauses and compaction still hold it there. Othrys renders Titan's, a worker's or the helper's context for an input when it hands that input over and sends it with it (`HostedInput.context`). For a compaction during a turn and for the reminder at a turn's end, the runner asks (`ask`) and Othrys answers. A context whose input never reached the agent goes out with the next input. The provider also requests a full context snapshot without advancing the digest cursor. The runner caches that Othrys-supplied text only in memory; a compaction during disconnection uses it immediately. Claude restores context through its compact session-start callback, Codex injects a developer context item, and Pi saves the snapshot as native extension data and projects it into model requests, preserving its order before later inputs.

Inputs have an application ID, text and an explicit image manifest containing paths, media types and SHA-256 digests. The application selects images from the original message, before adding memory, helper outcomes or other context. Adapters translate only supplied parts and check their bytes before delivery. Missing or changed images fail visibly. Claude uses a native UUID mapped back to the application input ID; Codex associates accepted starts and steering with their turn IDs. An input receipt can carry the harness's own intake time (`InputReceipt.at`). Claude's comes from its transcript: the user line of a message that opens a turn, or the queue removal of one folded into a running turn. Othrys saves the read receipt in `task.log` as soon as the harness takes an instruction. Receipts not yet saved, such as an instruction taken while the server was down, are rebuilt at start from the transcript lines written after the session's last saved turn record, counting the queued command Claude records for a folded message, so a restart never sends them again. Codex's receipt arrives as it starts or steers a turn with the input, so it carries no time and Othrys times it on arrival; a Codex input carried into the next turn stays unsettled until that turn confirms it.

Each `turn-ended` fact carries its completion time, input IDs, status, final text, assembled assistant messages, structured output, usage and any error. The helper parses this complete outcome. Input, terminal, compaction and structured-output events are critical facts; text, tools, thinking, usage, work and foreground activity are view events.

A worker card stays working while its session has native background work or one of its own hook-reported child agents is working, even after its foreground turn finishes. For a Claude Code session outside Othrys, the `Stop` hook names the background agents still running. Hook-reported children are matched by provider and parent session ID; ordinary subtasks and other sessions do not contribute. Ended workers remain stopped, and a child that has finished or ended no longer contributes activity. Only worker sessions close when idle: a worker's process closes 10 minutes after its session settles, and its next message resumes it. Titan's session stays open between turns. Foreground `finished` does not authorize idle cleanup. Cleanup requires no running turn or tool, unsettled input, pending control, queued native turn or background task. Claude's queue count and background-task replacement sets supply native knowledge; missing queue information keeps the session open. A Codex input refused by steering remains carried until its own turn settles. Codex child agents block cleanup until confirmed shutdown; background commands and unsupported native work also keep their owner open. Explicit close and server shutdown retain their existing authority.

## The runner

The runner is a small program (`apps/server/runner/program.ts`) that holds agent sessions outside the server. It loads the provider adapters and nothing of tasks, Titans, settings or the store: Othrys sends it all of that with a session's `open`, such as the hooks that keep an agent out of another polis and a command agent's command. ESLint refuses such an import in the adapters.

Othrys starts it with the first agent it opens, detached as the voice server is and in a systemd scope of its own where Othrys runs under systemd. `<OTHRYS_HOME>/runner/<version>/server/running.json` records its process. It listens on 127.0.0.1 at a port of its own choice, and closes a connection whose first frame does not carry the home's token. Its log lines go to Othrys, which writes them into the home's logs with the runner's process ID.

A restart, an upgrade or a crash of Othrys leaves the runner and its agents alone. The next Othrys finds the recorded process, and the runner answers with the sessions it holds and the inputs each agent has or had. Each Titan takes over the sessions its cards name (`apps/server/workers/take-over.ts`), and Othrys closes the rest. The runner drops a session whose agent is gone, and a turn it cut resumes as after any restart. For a session that is taken over:

- The runner sends every turn Othrys has not confirmed as saved, then the running turn from its start (`history.ts`). Each input comes back with the note Othrys gave it, so the message, the instructions and the context it carried are settled as usual. A turn's end is saved under an ID made of the turn, so it counts once.
- An owner's message that has no receipt and is not among the agent's inputs is handed over again, but only when it was saved after the runner opened this session (`openedAt`). The log does not say which session a message went to, and messages from before receipts existed never get one, so anything older counts as settled. If the last Othrys saved that the agent works but never handed the input over, that input starts the turn now, or the turn resumes as a cut one. A message to a worker goes again only when its saved record names this session.
- A question the agent still waits on, such as the context after a compaction, is asked again. Without an answer for 45 seconds the agent goes on without it.

A runner of another version of Othrys keeps an agent until its turn is over. The agent's next message opens its session in a runner of the current version, and the old runner ends with its last agent. A runner that does not answer, or answers with a protocol number Othrys does not know (`PROTOCOL` in `frames.ts`), is stopped with its agents, and their turns resume from the saved sessions. An older Othrys without a runner finds the agents in `children.json`, stops them and resumes them.

Without an Othrys for ten minutes, the runner stops its agents and ends. Stopping Othrys for good, rather than for a restart, stops the runners first, and they stop their agents.

When a runner dies or is stopped by something else, Othrys stops the agents it left and starts a new runner with the next agent. Each turn that was cut, of Titan, a worker or the routine helper, goes on once by itself in the new runner, as after a restart of a server that ran the agents itself. A turn whose runner stops a second time stays stopped and its chat asks for a message, because the turn itself may be what stops the runner; the helper hands such a batch to Titan. The other agents go on.

`/health` lists the runners with their version, process and number of agents, and `othrys setup check` names them.

## Transcript records

`apps/server/agents/claude.ts` and `apps/server/agents/codex.ts` decode their own transcript formats into `TranscriptRecord`, defined in `apps/server/agents/provider.ts`. `apps/server/agents/transcripts.ts` selects the reader through `readTranscriptRecord`. Records carry the message role and time, visible text, hidden wake boundaries, tool and thinking traces, calls and results, harvested notes and observed settings. Calls carry normalized command, file, query, URL, skill and description fields. Trace positions retain their original block indexes so thread entry IDs and pagination stay stable.

For Fable 5.1, Opus 5.5, Sonnet 5.5 and newer models, the API returns what Claude writes between tool calls as a note of a sentence or two in a thinking block; neither the live stream nor the saved transcript holds the full words. The Claude reader turns such a note into a message, so it shows with the turn's progress and enters the chat log. Any words under the `updates` thinking display are a note, and Claude Code also marks its record with `staysIfReplyIsCut`; other thinking stays a trace. Codex saves its commentary as full text. Pi saves notes as unmarked thinking, so they stay with its thinking.

The thread reader, latest-message feed, reply confirmation and hook harvesting consume that neutral shape. Redaction and display limits stay in their consumers. The browser imports the shared text and call presentation helpers; its bundle does not load the provider adapters.

Titan chat retains assistant commentary, tool calls and results across quiet endings and history paging, read from the native transcripts of every session Titan was configured with: older pages continue into the previous session, and the cursor names which one. Progress folds precede the reply they led to. Equal timestamps use native record positions to keep a tool result before its reply. Hidden inputs remain turn boundaries and never appear as owner text.

An explicit thread read returns a full page, including initial load, an older page and reconnect. Unsolicited Titan and worker chat updates carry entry-ID additions, replacements and removals, plus changed fold and timing records. Each page has a stream and version; a missing version causes the page to request a fresh page. Unchanged entries retain their browser objects so existing message rows can skip rendering. Every chat, Titan's and each task's, keeps the rows it loaded while it is open: older messages load by cursor as the owner reads up and join the page, the server keeps them in that chat's page for later updates, and a reconnect restores the loaded range. After a task's chat closes, the page keeps its rows for the eight worker chats updated last, so one opened again shows them at once and its first read asks the server to restore that range in one page. Revealing a comment whose message is not loaded reads older pages until it is. Othrys gives Claude Code the id of the owner's message as the input's own id when an input carries one owner message for the first time and the session has not sent that id before, so the transcript line has that id and Titan's chat pairs it with the owner's row by id, falling back to the delivered words. In a task's chat the owner's messages show from Othrys's record. In a session Othrys started no transcript user line shows as the owner's; in any other session, including an outside one continued in Othrys, one copy of each reply Othrys delivered (a line with its words written after the reply was sent), the steering notices that carried replies, a worker's start prompt and Codex's injected AGENTS.md instructions are left out, and what the owner typed into the agent's own terminal stays. The page keeps no Titan message history: chat loads only through these thread pages, and the page reads only the owner's latest message to Titan, through the resumed home socket.

Redaction happens before transport offsets are assigned, so a later read cannot shorten a chunk and break its rejoining. Streaming plain text includes the last received word while incomplete Markdown stays held until it can render. The saved transcript replaces live text without a second message.

## Usage

Each provider's adapter reads usage from its own transcript format and emits neutral `HostedUsage` events for live readings; `apps/server/accounts/usage.ts` picks the transcript reader by harness. Consumers never interpret vendor fields. `apps/server/accounts/usage.ts` combines those readings, recorded task totals and quota plan windows into `AgentUsage`. The server pushes that derived shape over the existing WebSocket; both the composer and task card render `apps/web/src/accounts/usage.tsx`. The browser keeps spend and usage in a separate live map and merges them into the displayed cards; its saved Titan state contains only confirmed event state.

Current context comes from the latest request. A transcript compaction boundary replaces it with the recorded compacted size or clears it if the boundary has no size. Synthetic assistant records do not change usage. Transcript fragments and task totals never substitute for current context. Recorded task tokens retain their worker and attributed Titan breakdown.

In `othrys task show --full`, `spend.cost` adds the latest running cost in US dollars saved for each worker session on the task. `spend.costNotRecorded` counts sessions with turn records and no saved cost, including Codex sessions and sessions whose turns all predate cost recording. The card’s Summary tab shows worker cost, recorded tokens and elapsed task time above the links.

Claude transcripts provide used tokens. Live readings can also provide the window and session cost. Othrys reads the window from Claude Code when the session opens or resumes and after each turn. Othrys passes `autoCompactWindow: 1000000` to each Claude session it starts. Claude Code caps that value at the model's window. In automatic mode, Claude Code can temporarily report a lower window before the first reply in a new session or after compaction.

The server provides transcript readings and task totals to the usage panel. Use the panel's refresh control to refresh plan windows.

## Task tool grants

Hosted workers and Titan sessions use the selected account’s Claude Code or Codex setup, including skills, MCP servers, plugins and apps. Othrys supplies session instructions, account login and model settings. Workers use the account’s configured tools with full access: Claude Code uses bypassPermissions and Codex runs without approval or sandbox prompts. Worker sessions disable Claude Code’s AskUserQuestion and Codex’s user-input request; workers ask in plain messages. Routine helpers have their own restricted tool and skill settings. The only task capability is `browser`, which adds an isolated headless Chrome session.

Changing only Titan's model keeps its native session in Claude Code, Codex and Pi. A smaller context window may require the harness to compact its conversation. If that turn fails, the error appears in chat; switching back continues the same native session. A hosted worker's listed model controls remain usable when its model catalog is unavailable. Other model names must be present in the catalog; a failed catalog read returns the normal validation error.

Titan delegates work through Othrys tasks. Othrys disables Claude Code’s Agent, Task, Workflow, cron, ScheduleWakeup, RemoteTrigger, Monitor, SendMessage and worktree tools for Titan, and turns off Codex’s multi-agent features for Titan. Claude Titan can use WebFetch, Bash for timers and upgrades, and TaskStop for its own background jobs. These restrictions apply to the session. Othrys does not edit login or project configuration.

Manage task tools in the UI. The `browser` capability gives the worker a named, isolated, headless `chrome-devtools-axi` session and instructions to stop it afterward. It clears inherited browser URLs, profiles and connection settings. No second browser server starts automatically.

Start-only additions configure the provider without changing the saved selection first. The attachment and grant commit together through the existing event transaction. A failure or crash before that commit leaves earlier grants intact; a retry uses the current recorded selection.

Failed tool reopening uses the host's existing delays and stops after as many attempts as there are delays. A new grant revision resets that bound; waiting for a hold or copy cleanup does not spend an attempt.

MCP servers, plugins and apps use the harness’s own configuration and need no task grant. Older MCP and plugin selections remain in event history.

A worker requests a capability by appending `reply: I need <capability> to <action>` to its assigned `worker.log`. A grant enables a tool. Writes by the tool still require the applicable authorization.

Othrys records each selection in the event log, waits for native turns, tools, background work, queues, pending controls and accepted inputs to settle, then reopens the same saved conversation with the selection. It confirms application after the replacement accepts input. Pending grants recover after restart. Discussion holds block tool changes; a previously pending grant waits for release. Pending application also waits for copy settlement and resumes afterward if its session folder remains available. Grants belong to the task; another task starts empty. Outside launch routes retain their own configuration and refuse dispatch tool flags.

## Composer drafts

Titan and task chats each keep one draft, including typed text and comments, in `titans/<titan>/drafts/<encoded-chat>.json` (the chat key is URL-encoded for portable filenames) under the Othrys home. Draft changes travel over the same resumed home socket as chat state, so another open device sees them. Text entered before a new Titan or task is confirmed follows its permanent chat identity. Task recovery copies use the stable client key, including after reloading before creation confirmation arrives. Sending clears the draft on every device. The next edit replaces a draft file that is damaged. Concurrent edits use last-edit-wins: compare the edit timestamp, then the edit ID to break a tie. Empty drafts retain their edit identity so a delayed offline save cannot resurrect sent text. Device clocks should agree; each device advances its next edit beyond the latest draft it has seen.

Keystrokes update only the in-memory draft. IndexedDB recovery writes and server saves share a 500 ms pause. Send, page hide, visibility changing to hidden and chat unmount flush the latest draft immediately, including its recovery copy while the device is disconnected or a server save is pending. Disconnected edits retry when the connection returns. A failed save leaves the draft editable and is recorded only in logs. Existing localStorage comments are imported once and their old keys are removed after the recovery copy is saved. Draft keys include the server installation, Titan and chat so separate installations cannot share drafts accidentally.

The task-creation prompt uses the same persistence, but the open form, title, repository and form identity remain local to the device. Task-creation forms have no cross-device synchronization guarantee.

Each durable draft write emits one `draft.save` server log line with the Titan ID, chat key in `name`, UTF-8 draft payload `bytes`, and `sincePreviousMs` for that chat. The first save after mounting the Titan omits the interval because there is no previous observation. These measurements use the normal log settings and have no UI surface; client save failures keep their existing log.

## Pi

[Pi](https://github.com/earendil-works/pi) uses the shared agent runtime with an RPC driver (`--harness pi`). Othrys runs it as `pi --mode rpc` in the task's folder and talks to it over that RPC: a message starts a prompt, a message sent mid-turn steers it, Stop aborts it, the effort control sets Pi's thinking level, and a new model comes from Pi's own list (`provider/model`, as `pi --list-models` prints it). A session keeps Pi's own file under the account's folder (`PI_CODING_AGENT_DIR`, `~/.pi/agent` by default); the card's conversation and its recovery read that file, and Othrys resumes it with `--session` after an idle close or a restart. Pi loads its own settings, skills and extensions from that folder, as the other harnesses do; Othrys adds its instructions with `--append-system-prompt` and trusts the task's folder with `--approve`.

`/compact` compacts the Pi session through its native RPC control. Text after the command supplies instructions for its summary. Othrys records manual and automatic compactions separately, updates the context reading when a manual compaction finishes, and clears the compaction gate after completion or failure. Stop keeps its ordinary cancellation and queue behavior. The command itself never becomes a conversational request to the model.

Add a Pi account in Settings → Accounts, choose Pi, and enter its agent config folder (`~/.pi/agent` by default). Pi lists only the models that folder is signed in to, so a folder with no login gets an error in the model picker that names the folder, instead of an empty list. A Titan switching to or from Pi carries its conversation like the other harnesses; Pi's tool calls arrive in Claude Code or Codex as text, and a Claude Code or Codex conversation arrives in Pi as text messages. Pi has no hooks and quota-axi does not read its plans, so its cards show no plan windows, and a Pi started outside Othrys is not seen.

Pi's effort menu follows each model's `reasoning` and `thinkingLevelMap` catalog metadata. `off` appears as “No thinking”. Othrys sends an explicit choice with `set_thinking_level` and reapplies it after a native model change; turns and restarts keep the saved choice.

An expired OpenAI OAuth login appears in chat with `pi auth login openai` as the recovery command. Run it with the account's Pi config folder selected, or choose another working model to continue the same conversation.

## Command agents

A new agent CLI needs only an entry under `global.agents` in `settings.json`:

```json
{
  "global": {
    "agents": {
      "my-cli": {
        "label": "My CLI",
        "command": ["my-cli", "--session", "{session}", "--model", "{model}"],
        "models": ["small", "large"]
      }
    }
  }
}
```

This adds the account `agent:my-cli` to the existing account/model pickers and dispatch candidates. Start it with `othrys task start <task> --harness agent --account agent:my-cli --model small`. The account is derived from the entry, so it needs no separate account registration. Removing the entry removes that account from new choices. Its label and model list come from this entry; its CLI keeps its own authentication.

Each turn starts the command in the task's folder. The command is an argument array, never a shell string. Othrys replaces `{session}`, `{model}`, `{effort}`, `{cwd}` and `{instructions}` within arguments. It sends the message on stdin and closes stdin; a command using `{prompt}` instead receives the message in that argument. Session instructions are also available in `OTHRYS_INSTRUCTIONS`. The CLI must accept noninteractive input and exit at the end of a reply. Configure its own resume/session flag with `{session}` to preserve its native conversation between turns. A follow-up reuses that identifier, including after restarting Othrys.

Stdout streams into chat. Exit zero completes the turn; a nonzero exit shows stderr's bounded tail, or the exit code when stderr is empty. Stop terminates the process group, with a forced cleanup if necessary, and leaves the session available for another message. Messages sent during a turn wait for the next invocation. Othrys retains text conversations under `<home>/agents/<name>/sessions/`; tool activity, image input, native model discovery and mid-turn steering require an optional driver. Plain command agents do not report token counts or cost. Cross-agent conversation conversion requires a driver; a plain command resumes only its own CLI session.

The shared runtime is `apps/server/agents/agent-session.ts`. Both the plain command driver and Pi use it for turn ownership, receipts, follow-ups, cancellation and outcomes. Pi adds its RPC dialect, tools, steering, usage, native model discovery and session conversion. Its transcript reader also exposes native assistant errors, including empty failed replies, so those failures remain visible after reopening chat. Imported assistant messages include Pi's complete required metadata and zero usage: carrying history does not count it as a new model call.
