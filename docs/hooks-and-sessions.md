# Hooks and sessions

[Back to Othrys](../README.md)

## Add your agents

```sh
othrys setup hooks                    # Claude Code and Codex, whichever config folder exists
othrys setup hooks --harness codex    # just one
othrys setup hooks --preview          # show what would change
othrys setup hooks --remove           # take Othrys's hooks out again
```

This adds a reporting hook to `~/.claude/settings.json` and `~/.codex/hooks.json` (`CLAUDE_CONFIG_DIR` and `CODEX_HOME` are honored) and to the login folder of every Claude and Codex account in `settings.json`, keeping every other hook. The hook is one small program, `hooks/othrys-hook` in the Othrys home. It writes each report to a file and never waits for the server.

When a new session starts inside an attached project, the hook prints the project's open tasks from their `task.json` files. Resumed sessions get no summary.

For each repository in `projects.<name>.github` in `settings.json`, the hook also lists up to 50 open issues and 50 open pull requests with review state, most recently updated first. The hook reads a local cache. While the project has a live task, the server makes one GitHub request per repository at most once every 5 minutes. After a quiet spell, the first session may see old data or no GitHub summary. Workers and Titans, whose sessions get no summary, run `othrys github` for the same lists.

Othrys registers only the events below. Each is for a session started outside Othrys; a session Othrys runs reports its own turns, background agents, compactions, settings and transcript, so there every hook but `PostToolUse` exits at once.

| Event | Runs on | What Othrys takes from it |
| --- | --- | --- |
| `SessionStart` | every start | The session, its transcript, terminal and settings; prints the project summary |
| `UserPromptSubmit` | every prompt | The turn started; the title, terminal and settings |
| `PostToolUse` | Claude Code: a command holding `gh pr create` or `gh-axi pr create`. Codex cannot filter by command, so the hook runs after each `Bash` call and drops the others | The pull request link, also for sessions Othrys runs |
| `PostToolUseFailure` | Claude Code, a failed tool | A turn you interrupted, which sends no `Stop` |
| `Notification` | Claude Code, a prompt waiting for an answer or an idle session | Whether Othrys may type into the terminal |
| `PostCompact` | every compaction | New transcript notes, since `/compact` sends no `Stop` |
| `Stop`, `StopFailure`, `Interrupt` | the end of a turn | The turn finished. Claude Code's `Stop` names the background agents still running, which keep the session working |
| `SessionEnd` | the end of a session | The session ended |
| `PostModelSwitch` | Claude Code, a model change | The new model |

Hooks record sessions for explicit attachment and watch one thing in each: whether the agent is working on a turn (from a prompt) or finished it (Claude Code's and Codex's Stop hook), shown as a small indicator on the card. A repeated report advances a private source timestamp without adding an event or syncing a row to the page. Raw reports go to the diagnostic log through bounded asynchronous appends. Changes to task state remain events. The same holds for any push with a `source`, such as Othrys's own. Ad-hoc sessions never create tasks; sessions without an interactive terminal stay in recorded history. Each interactive session records the terminal it runs in so the Titan can type your replies into it: a tmux pane, a Herdr pane, or an iTerm2 or Terminal window (macOS asks once to let Othrys control that app; the answer lives under System Settings > Privacy & Security > Automation). A task without a reply route reports a delivery error; failed CLI sends retain their recorded delivery state. Already had the hooks installed? Re-run `othrys setup hooks` to enable typing into sessions. Codex asks you to review and trust new hooks once: run `/hooks` in Codex after installing. After an upgrade, the server brings the hooks installed for its home up to date when it starts, in every registered login folder, keeping the runtime they were installed with; hooks of another home are left alone. It installs the program first and checks that it runs. If that fails, the old hooks stay as they were. If the program is later missing or damaged, the agent goes on as if there were no hook, and the next server start puts the program back. The shell script of earlier versions, `hooks/othrys-hook.sh`, stays in the home for sessions still using it; delete it once none are. The session-start hook names the installation folder, not a build folder, and runs the summary of whichever build is active.

## Files of another Titan

An agent does not open files of another [Titan](data.md#where-data-lives). Othrys gives this hook only to the Claude Code sessions it starts, Titans and workers, through each session's own settings. Your login folders do not have it, so sessions you start in a terminal never run it. With one Titan in `settings.json` there is no hook.

The agent's Titan is the one that started it, and its folders are read from `settings.json` at each call. `Read`, `Edit`, `Write` and `NotebookEdit` are checked by their path, also when its folder does not exist yet. `Grep` and `Glob` are checked by the folder they search; a search from a folder above another Titan's goes on. A command is only read as text, so this stops a mistake, not an intent: it finds a path written in the command, also in quotes, with spaces or after a `cd`, and leaves alone quoted sentences, heredocs, `othrys` commands and paths that do not exist.

These stay free: every file outside the folders of all Titans; every file in a folder of the agent's own Titan, also when another Titan has it too; the folder a worker was let into with `--once`; the agent's own setup, by its link and by its real path (what `~/.agents`, `~/.claude`, `~/.codex`, the login folder and the home's dotfiles link to); and the folder Othrys is installed in, since Othrys sends agents to its skills there. When the settings cannot be read, the agent goes on.

A refusal names the other Titan and the agent's own folders. When a file of the same name and content lies in those folders, at most two folders down, it says to use that one, so a script copied there is found from its old path. It also gives the command to run when the owner asked for that file: `touch` on one file under `runtime/titan-files/` in the Othrys home. It opens that Titan's folders to that one agent for a day, as `--once` lets one task use another account, and changes no setting.

A memory of another Titan is only a warning: the hook stops the first call, names the memory of the agent's own Titan, and lets the same call through when the agent repeats it. It notes under `runtime/titan-files/` that the agent was told, so an agent hears about each memory once a day. A memory belongs to a Titan when it is its own file, its archive or its Away preferences at `hypnos/<titan>/rules.md`, or the memory of a project whose folder it has or whose row it shows. The files kept from before Titans had folders are warned about the same way. No warning comes for a project that both Titans have, or for `owner.md`, `workers.md` and `archive.md`, which every Titan shares.

Not covered: Codex, where a hook would run on every command in your own terminals too; Pi, which has no hooks; and the routine helper, which runs with hooks switched off.

## Stopping programs by name

On a Mac, `pkill` reads every word after the first pattern as one more pattern, so `pkill -f "deslop run" -u $USER -n` stops nearly everything the user runs. Agents that Othrys starts, Titans and workers on Claude Code, Codex and Pi, therefore find Othrys's own `pkill`, `killall` and `tmux` first in `PATH`, in `runtime/bin/` of the Othrys home. The server writes them each time it starts an agent, for the programs the computer has.

- `pkill` and `killall` match what the real ones match, then signal only what the same task's agent started: programs below it, background programs that outlived their shell, and what runs in its tmux sessions. The shell that called them and everything above it, up to the agent itself, is spared. For `killall`, only the signal, user, ignore-case and pattern options count.
- `tmux new-session` marks the session with the agent that started it. `tmux kill-server` ends the sessions carrying the agent's mark instead of the server everybody shares. Every other tmux command goes straight to tmux.
- One line on stderr names what was signalled and what was left alone. The exit code is 0 when something was signalled and 1 when nothing was.

Only the nearest agent counts, so an agent that started the Othrys server does not own the programs of the agents in it. From a tmux pane whose session no agent marked, the commands stop nothing and name what they found.

An agent that means to stop something else uses `kill <pid>`, or the real program by its full path. Your own terminals keep the real programs, except in a tmux server that an agent started: tmux hands its environment to every pane.

Othrys knows an agent's programs by `OTHRYS_AGENT` in their environment. macOS hides the environment of its own programs, such as `/bin/sleep`, so one of those that outlived its shell is left alone, and so is a tmux session started before this or on another tmux socket. The commands do not cover an agent that runs `kill` with the wrong process ID, a login shell the agent starts itself, or Codex with its `shell_snapshot` feature off: those shells put the system's folders first.

## Sessions and reply routes

Attach a recorded session to a task in the UI. Inspect it in the UI or read its `task.log` and recorded transcript files and send a reply with `othrys send --task <task> --about <kind> --text "<message>" --titan <id>`. See [Provider sessions](provider-sessions.md) for hosted conversations and [Data and privacy](data.md) for retention.
