---
name: inscribe
description: Use when the owner asks Titan to inscribe, or when Othrys asks Titan to inscribe before a compaction or reset. Sweeps the conversation since the last inscribe for durable preferences and know-how, saves them straight into the Markdown memory files, curates every file, and reports per file with a safe-to-reset verdict.
user-invocable: true
metadata:
  internal: true
---

# Inscribe

Inscribe leaves the next session a compact, current map of how the owner works and how the projects work. It saves straight into the memory files and never asks whether to save: running inscribe is the owner's go-ahead. It saves preferences and know-how only, never task state. Task cards, their logs and the project columns already hold what is open, pending, running, merged or waiting.

## The memory files

These files are the memory, whatever memory the harness keeps. They live under `memory/` in the Othrys home (`$OTHRYS_HOME`, default `~/.othrys`). Edit them with ordinary file tools.

| File | Holds | Sections, in this order |
|---|---|---|
| `owner.md` | the owner's preferences and know-how for every Titan | Preferences, Know-how |
| `poleis/<polis>.md` | what applies only to Titans in that polis | Preferences, Know-how |
| `titans/<titan>.md` | what applies only to this Titan: its scope and its own way of working | Scope, Preferences, Know-how |
| `projects/<name>.md` | private notes for Titan and workers about one project: what it is, how its build, tests, CI, releases and deploys work, and standing worker notes | Profile, Preferences, Know-how, Workers |
| `archive.md` | stale entries moved out of the files above; never loaded | one `## <source file>` section per source |

Every file has the same shape:

```markdown
# Project othrys
<!-- memory tiers: see the inscribe skill -->

## Know-how

- PR CI waits on the ci environment and Titan approves each run. <!--a:2026-12-01-->
- Deslop fix pushes start a new CI run that needs approval again (until deslop stops pushing during approved runs). <!--p:2026-12-01-->
- Never serve a copy of a real Titan: it resumes agents and follows PRs.
```

- The title line names the file; the comment line points here. Keep only the sections in the table, in that order, and leave out empty ones.
- One fact per bullet, one line each, in plain words a fresh agent can act on. No nested bullets, tables or prose paragraphs.
- Put a fact in the narrowest file it applies to: one project's fact goes to that project's file, a polis's to its polis file, a rule for every Titan to `owner.md`.
- When the fact already lives in a project's code, `AGENTS.md`, `README.md` or docs, write a one-line pointer to that source instead of a copy.

## Tiers

Each bullet carries at most one marker at its end:

- No marker: `pinned`. It never decays and changes only when the owner or reality changes it. Preferences, rules and profile facts are usually pinned.
- `<!--a:YYYY-MM-DD-->`: `aging`. The date is the last time a session used, confirmed or re-derived it. At 30 days or more it is stale.
- `<!--p:YYYY-MM-DD-->`: `perishable`. Same date rule, stale at 7 days or more, and its text names a checkable expiry: a version, a pull request, a dated expectation. A fact with no checkable expiry is `aging`, not `perishable`.

Refresh a date only on evidence from the swept conversation that you can name in the report. Reading the file, the fact's importance or how plausible it sounds is not evidence.

## Pass

1. Run `othrys titan inscribe start --titan <titan>`. It prints the milestone ID, `historySince` (the previous inscribe milestone, or `origin`), `after`, the log position the sweep starts after, and `through`, the last position this pass covers. The range spans the compactions and agent changes since the previous pass, so nothing said before a compaction is skipped.
2. Read every memory file this Titan loads in full before writing: `owner.md`, its polis file, its own file and each attached project's file, plus `archive.md`. Your digest carries them and names their folder.
3. Sweep only what happened since that milestone; never read whole transcripts.
   - Owner messages: `othrys titan messages --after <after> --titan <titan>`, paging from each page's `through` until you pass this pass's `through`.
   - Your own replies in that range: follow the transcript path and position recorded in `titan.log`'s turn records from the milestone on, or read around one message with `othrys titan message --id <id> --before <n> --after <n>`.
   - Worker reports: the `worker.log` and `task.log` lines of tasks with activity in that range.

   Look for preferences the owner stated in passing, rules and approvals that outlive one task, settled decisions about how to work, and project know-how: how the repository, its CI, releases and deploys work, sharp edges, workarounds and their causes. Keep owner instructions separate from worker recommendations: a worker's suggestion becomes memory only when the owner or Titan settled it.
4. Leave out task state: open work, task status, pull requests in flight, pending questions, who is doing what, and links to resume. Leave out secrets and credentials.
5. Check each finding before filing it: against the project's code, `AGENTS.md` and docs, and against what the memory files already say.
6. Classify each finding against the file it belongs in: new, a duplicate of an entry, superseding an entry, or showing an entry is stale. Rewrite rather than append: fold a duplicate into the entry that holds it, rewrite a superseded entry in place, and prefer a one-sentence rewrite to a second entry that says nearly the same.
7. Curate every file you read, not only the ones a finding lands in:
   - Judge each dated entry against its tier clock. Refresh one this sweep re-confirmed; move a stale one to `archive.md`.
   - Re-check a stale perishable entry against its expiry: still open means refresh its date, resolved or no longer checkable means archive it.
   - Archive completed history, old versions and paths, resolved alternatives, old figures and task state that slipped in; merge duplicates.
   - Never drop a unique current fact: it stays, moves to a narrower file, or goes to `archive.md`.
   - In `archive.md`, add each moved entry under its source file's section with its tier, its last date and a one-line reason.
   - Restructure any file that does not match the layout above: move bullets under the right section, split multi-fact bullets, and give unmarked entries that are not pinned facts a dated marker when the sweep confirms them, or archive them when nothing current supports them.
8. Run `othrys titan inscribe finish --titan <titan> --through <through>`. If the pass cannot complete, run `othrys titan inscribe fail --titan <titan> --error "<why>"` instead.

## Report

End with a short report the owner can read on a phone:

- One line per file you read: `unchanged`, `added`, `rewritten`, `archived` or `moved`, with what changed.
- Each finding you left out on purpose and why, when it is not obvious.
- Safe to reset: yes only when every durable finding from the sweep is in a file. Otherwise say what is missing. Reset-safe means nothing this conversation learned is lost; it never claims the files are correct beyond what this pass checked.
