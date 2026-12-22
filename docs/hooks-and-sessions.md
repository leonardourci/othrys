# Hooks and sessions

[Back to Othrys](../README.md)

## Add your agents

```sh
othrys setup hooks                    # Claude Code and Codex, whichever config folder exists
othrys setup hooks --harness codex    # just one
othrys setup hooks --preview          # show what would change
othrys setup hooks --remove           # take Othrys's hooks out again
```

This adds a reporting hook to `~/.claude/settings.json` and `~/.codex/hooks.json` (`CLAUDE_CONFIG_DIR` and `CODEX_HOME` are honored), keeping every other hook.

When a new session starts inside an attached project, the hook prints the project's open tasks. Resumed sessions get no summary.

For each repository in `projects.<name>.github` in `settings.json`, the hook also lists up to 50 open issues and 50 open pull requests with review state, most recently updated first. The hook reads a local cache. While the project has a live task, the server makes one GitHub request per repository at most once every 5 minutes. After a quiet spell, the first session may see old data or no GitHub summary.

Hooks record sessions for explicit attachment and watch one thing in each: whether the agent is working on a turn (from a prompt or tool call) or finished it (Claude Code's and Codex's Stop hook), shown as a small indicator on the card. For a session Othrys runs itself, the working and finished state comes from Othrys, which starts and ends each turn; that session's hooks never change it, because they can arrive late or out of order. A repeated report advances a private source timestamp without adding an event or syncing a row to the page. Raw reports go to the diagnostic log through bounded asynchronous appends. Changes to task state remain events. The same holds for any push with a `source`, such as Othrys's own. Ad-hoc sessions never create tasks; sessions without an interactive terminal stay in recorded history. Each interactive session records the terminal it runs in so the Titan can type your replies into it: a tmux pane, a Herdr pane, or an iTerm2 or Terminal window (macOS asks once to let Othrys control that app; the answer lives under System Settings > Privacy & Security > Automation). A task without a reply route reports a delivery error; failed CLI sends retain their recorded delivery state. Already had the hooks installed? Re-run `othrys setup hooks` to enable typing into sessions. Codex asks you to review and trust new hooks once: run `/hooks` in Codex after installing. After an upgrade, the server brings the hooks installed for its home up to date when it starts, keeping the runtime they were installed with; hooks of another home are left alone. The session-start hook names the installation folder, not a build folder, and runs the summary of whichever build is active.

## Sessions and reply routes

Attach a recorded session to a task in the UI. Inspect it in the UI or read its `task.log` and recorded transcript files and send a reply with `othrys send --task <task> --text "<message>" --titan <id>`. See [Provider sessions](provider-sessions.md) for hosted conversations and [Data and privacy](data.md) for retention.
