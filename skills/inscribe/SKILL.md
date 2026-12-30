---
name: inscribe
description: Save durable preferences and project know-how when the owner asks or Othrys requests a pass before automatic compaction. Sweep from the last successful pass, curate the memory files, and report whether Titan can safely reset.
user-invocable: true
metadata:
  internal: true
---

# Inscribe

Save durable preferences and project know-how directly to memory. Running inscribe authorizes the edits. Keep task state on the board and in task logs. Othrys also requests a pass between turns when this Titan reaches 85% of its agent-reported context window, with waiting owner messages first. Workers keep ordinary compaction. A successful standalone Titan pass is followed by compaction once the turn settles. A typed `/compact` requests a save first and compacts even if saving fails or the turn ends without finishing a pass. An automatic request names one existing pass: add `--key <that key>` to the start command in step 1 to read that pass's saved bounds, finish or fail it with the same key, and let Othrys compact afterwards even on failure. If a long turn already compacted itself, Othrys runs the pass afterwards without compacting again. When the owner sends `/inscribe-compact`, Othrys asks for a pass and compacts this session only after the finish command succeeds; a failed pass, or a turn that ends without finishing one, skips the compaction.

## The memory files

Edit the Markdown memory files in the Othrys home (`$OTHRYS_HOME`, default `~/.othrys`): `memory/` holds the owner, worker and archive files, `titans/<titan>/memory.md` the Titan's and `projects/<name>/memory.md` each project's.

| File | Holds | Sections, in this order |
|---|---|---|
| `owner.md` | the owner's preferences and know-how for every Titan | Preferences, Know-how |
| `workers.md` | rules every worker needs in every project: permissions already given, limits and how to run long or heavy jobs | one section per topic |
| `titans/<titan>/memory.md` | what applies only to this Titan: its scope and its own way of working; the section `## For my workers` reaches its workers whole, and nothing else of the file does | Scope, Preferences, Know-how, For my workers |
| `projects/<name>/memory.md` | private notes for Titan and workers about one project: what it is, how its build, tests, CI, releases and deploys work, and standing worker notes | Profile, Preferences, Know-how, Workers |
| `archive/titans/<titan>.md` | stale entries from the Titan's file and its projects' files, excluded from Titan's ordinary context | one `## <source file>` section per source |
| `archive.md` | stale entries from `owner.md` and `workers.md`, which every Titan shares | one `## <source file>` section per source |

Use this layout for active memory files:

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
- Put a fact in the narrowest file it applies to: one project's fact goes to that project's file, what applies to one Titan to its file, a rule for every Titan to `owner.md`, a rule for this Titan's workers to its section `## For my workers`, with headings of level three or deeper inside it, a rule for every worker to `workers.md`.
- When the fact already lives in a project's code, `AGENTS.md`, `README.md` or docs, write a one-line pointer to that source instead of a copy.

## Tiers

Each bullet carries at most one marker at its end:

- No marker: `pinned`. It never decays and changes only when the owner or reality changes it. Preferences, rules and profile facts are usually pinned.
- `<!--a:YYYY-MM-DD-->`: `aging`. The date is the last time a session used, confirmed or re-derived it. At 30 days or more it is stale.
- `<!--p:YYYY-MM-DD-->`: `perishable`. Same date rule, stale at 7 days or more, and its text names a checkable expiry: a version, a pull request, a dated expectation. A fact with no checkable expiry is `aging`, not `perishable`.

Refresh a date only on evidence from the swept conversation that you can name in the report. Reading the file, the fact's importance or how plausible it sounds is not evidence.

## Pass

1. Run `othrys titan inscribe start --titan <titan> --json`. Save the `milestone`, `after`, `through` and `memory` fields. `memory` is the startup memory every session loads: its estimated `tokens` (bytes / 3), the `budget`, `overBudget` and each file's tokens. Read positions greater than `after` and at most `through`. The range starts at the last successful pass's saved position, or at the start of the log.
2. For an automatic request, first check the bounded new messages and task-card records in step 3. Only when neither contains anything lasting to save, finish the existing pass immediately without editing memory. Otherwise read `owner.md`, this Titan's file and each attached project's file in full using the paths in the digest. Also read `workers.md`, `archive.md` and your own `archive/titans/<titan>.md` under the home's `memory/` directory. Start with an empty file for any path that does not exist.
3. Sweep only what happened since that milestone; never read whole transcripts.
   - Owner messages: `othrys titan messages --after <after> --titan <titan> --json`. Use each page's `through` as the next cursor. Stop when you reach the pass's `through` or the cursor stops advancing. Include only messages within the pass's bounds.
   - Read your replies with `othrys titan chat --titan <titan> --after <chat-position> --kinds owner,agent`. Page through `titans/<titan>/chat/chat.log` using chat positions. Match the owner messages and turn records to the pass bounds before including replies. A line marked `owner via <name>` came from another agent, so it is no preference of the owner. For replies missing from chat, follow the transcript paths in this Titan's `activity.log`. For context around a message, use `othrys titan message --titan <titan> --id <id> --before <n> --after <n>`.
   - Task cards: for every project this Titan touched in the range, include cards with activity in that range, even closed or hidden cards and subtasks. Find their folders under `projects/<name>/tasks/` (including nested `subtasks/`); `task.json` names the task, project and Titan. Use `othrys task history <task> --titan <titan> --full --json --before <through + 1>` and page backwards with its `next` cursor, stopping at `after` or a cursor for another Titan. Keep only events with `after < seq <= through`; these are Titan event positions, not native log line numbers. Skip cards with no events in the range.
   - Read those cards' Activity from that history: owner words on the card and drawings are saved in `card.replied` and `titan.message` text, including the drawing comment's quote, words and version. Distinguish the owner's words from quoted text and agent-authored messages. Include `card.noted` notes and `task.worker-line` reports. Read starting instructions/description (`task.created`, `task.brief`) and summary (`card.noted` with kind `summary`, plus outcome notes). For missing or clipped text, read the matching record by ID in that card's `task.log`; use `state.md` first to orient yourself. Read earlier instructions or summaries only as context for in-range activity, never sweep older history or include later edits as new evidence.
   - Save lasting preferences and project know-how from each card in that project's `memory.md`, folding duplicates into existing entries. Never read task chat logs or worker transcripts, and never request a new summary for the pass.

   Look for standing preferences, settled ways of working and project know-how, including build, CI, releases, deploys and the causes of recurring problems. When the owner names a project, give it priority within the sweep. Save a worker recommendation only if the owner or Titan adopted it.
4. Leave out task state: open work, task status, pull requests in flight, unanswered messages, who is doing what, and links to resume. Leave out secrets and credentials.
5. Check each finding before filing it: against the project's code, `AGENTS.md` and docs, and against what the memory files already say.
6. Classify each finding against the file it belongs in: new, a duplicate of an entry, superseding an entry, or showing an entry is stale. Rewrite rather than append: fold a duplicate into the entry that holds it, rewrite a superseded entry in place, and prefer a one-sentence rewrite to a second entry that says nearly the same.
7. Curate every file you read, not only the ones a finding lands in:
   - Archive a perishable entry once its expiry passes. If it reaches seven days, keep it only when the expiry can be checked, is still ahead and this sweep reconfirmed the entry.
   - Refresh dates from this sweep's evidence. Archive aging entries that still reach 30 days after any refresh.
   - Archive superseded durable facts and merge duplicates. Remove task state and secrets from active files and the archive.
   - Never drop a unique current fact: it stays, moves to a narrower file, or goes to the archive of its source.
   - In the archive, add each moved entry under its source file's section with its tier, its last date and a one-line reason. When `archive.md` still holds a section that came from your own files, move it whole to `archive/titans/<titan>.md`: write it there first, check that it is there, then take it out. Leave a section of another Titan alone.
   - Restructure any file that does not match the layout above: move bullets under the right section, split multi-fact bullets, and give unmarked entries that are not pinned facts a dated marker when the sweep confirms them, or archive them when nothing current supports them.
   - Recalculate the startup total after curation from `owner.md`, this Titan's file and each attached project's file, including any created during this pass. Use the UTF-8 byte length of the full files, including headings, markers and newlines. Add the byte lengths before dividing by three and rounding up.
   - If still over `memory.budget`, move any project-only or Titan-only entries in `owner.md` to their proper files and recalculate. If still over, estimate the startup total with every aging entry in those startup files archived. If that would still exceed the budget, leave the aging entries in place and report why. Otherwise archive aging entries from the startup files in order of oldest marker date first, stopping as soon as the recalculated total fits. Pinned and perishable entries are ineligible for budget-driven archiving.
8. After saving all durable findings and curating the files, run `othrys titan inscribe finish --titan <titan> --key <milestone> --through <through> --json` and keep its `memory` field, the total after this pass. If any part of the sweep or save could not complete, run `othrys titan inscribe fail --titan <titan> --key <milestone> --error "<why>"` to preserve the previous sweep cursor.

## Report

For an automatic request, send no report to the owner; Othrys shows one plain milestone in the chat. If the owner has not joined the turn, end with `NO_REPLY` alone; answer any owner message normally. For an owner-requested pass, end with a short report the owner can read on a phone:

- One line per file you read: `unchanged`, `added`, `rewritten`, `archived` or `moved`, with what changed.
- Startup memory before and after the pass, from the start and finish `memory` fields, against the budget. If either measurement is unavailable, say which one and why. If the final total is over budget, say so and explain what kept it over.
- Each finding you left out on purpose and why, when it is not obvious.
- Say whether it is safe to reset. Say yes only after the sweep, file saves and finish command all succeed. If anything is missing, name it.
