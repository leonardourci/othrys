---
name: othrys-write-hooks
description: Rules for adding or changing a hook that Othrys installs in Claude Code or Codex, such as a check before a tool call, a report after one or a rule that blocks an action. Covers whether a hook is needed at all, choosing the event and matcher, silence, speed, failing open and testing. Read before writing in apps/hook/ or changing which hook events Othrys registers.
paths:
  - "apps/hook/**"
  - "apps/server/setup/hooks.ts"
  - "apps/server/setup/hook-program.ts"
  - "apps/server/hooks/**"
---

# Write a hook

The agent waits for every hook, in every session on the computer. Each one has to earn that wait.

## Is a hook needed?

- [ ] Look for another source first. A session Othrys runs already reports its turns, background agents, compactions, settings and transcript through its own stream. A transcript, a file or `gh-axi` may already hold the fact.
- [ ] Guidance for an agent belongs in a skill or `AGENTS.md`. A hook that only reminds costs time on every call and is soon ignored.
- [ ] A hook fits when only the harness knows the fact at that moment, or when an action must be stopped before it happens.

## Write the rule

- [ ] Add one entry to `RULES` in `apps/hook/src/rules.rs`. It names the harnesses, event, matcher and check, which answers with nothing, a report or a refusal. Setup reads the list from the program, so the event is registered nowhere else.
- [ ] Choose the narrowest event and matcher, so the harness does not start the hook at all for other calls. For Claude Code, use `only` to filter by command. Codex cannot filter by command, so the check must turn the others down at once.
- [ ] Keep one rule for each event of a harness, and let its check cover the cases. A test enforces this.
- [ ] Set `hosted` only when Othrys's own stream cannot give the fact.
- [ ] Let the check return `Outcome::Block` with a message only for a `PreToolUse` rule. The program answers with the harness's own JSON, never with an exit code: the installed command ignores exit codes, so a missing or damaged program cannot stop the agent. The message tells the agent what to do instead, and how to go on when the owner asked for it. A rule that does not block says nothing.
- [ ] Mark a rule `session` when it is only for agents Othrys starts. Setup leaves it out of the login folders, and Othrys adds it to the settings of each session, as `apps/server/titan/file-guard.ts` does. That keeps the owner's own terminals free of it, and `if` can hold values from `settings.json`.
- [ ] Before a blocking rule ships, run it over recent transcripts and read every case. The rule about other Titans' files would have stopped real work 48 times and Othrys's own skills 4 times; no unit test showed that.

## Keep it safe

- [ ] Decide from the event and local files. Never use the network, the server, another program or a model. The session-start summary is the one exception that starts a program.
- [ ] Fail open. When a file is missing or the event looks different, the check returns `Outcome::Nothing` and the agent goes on. Compare real paths: one folder can have two spellings through a link.
- [ ] A check that reads a command's text stops mistakes, not intent: a command can be written in many ways. Say so where the rule is described.
- [ ] Write it in Rust, in this program. Starting Node takes about 26 ms and a shell script several small programs, while the whole program takes about 1 ms. A shell hook also lost reports when `FORCE_COLOR` was set.

## Prove it

- [ ] Add a test for the rule in `rules.rs`: an event it acts on, a near miss it leaves alone and an event it cannot read.
- [ ] Add a case to `tests/hooks/hooks.test.ts` when the server does something new with the report.
- [ ] Measure the time per call before and after, and put both numbers in the pull request.
- [ ] Update the event table in [Hooks and sessions](../../../docs/hooks-and-sessions.md). A changed Codex rule needs an Upgrade note: Codex skips a changed hook until its owner reviews it in `/hooks`.
