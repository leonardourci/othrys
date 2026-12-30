---
name: inscribe
description: Save durable preferences and project know-how when the owner asks or Othrys requests a pass before automatic compaction. Sweep from the last successful pass, rewrite the memory files shorter, and report whether Titan can safely reset.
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
| `archive/titans/<titan>.md` | notes that left the Titan's file and its projects' files, excluded from Titan's ordinary context | one `## <source file>` section per source |
| `archive.md` | notes that left `owner.md` and `workers.md`, which every Titan shares | one `## <source file>` section per source |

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
- When the fact already lives in a project's code, `AGENTS.md`, `README.md` or docs, leave it out, or write a one-line pointer to that source when it is hard to find.
- A note that matters only in one situation may move to a document in `documents/`, leaving one line that says when to read it.

## Permanent and dated notes

Each bullet carries at most one marker at its end:

- No marker: permanent. It is never dropped, but every pass may reword it, shorten it or merge it with another. Preferences, rules and profile facts are usually permanent.
- `<!--a:YYYY-MM-DD-->`: aging. The date is the last time a session used, confirmed or re-derived it. It leaves after 30 days.
- `<!--p:YYYY-MM-DD-->`: perishable, for a fact with a checkable expiry named in its text: a version, a pull request, a dated expectation. It leaves after 7 days.

Othrys adds a count, as in `<!--a:2026-12-01/3-->`: the passes that did not use the note. At 10 the note leaves as well. Keep the marker as it is when you reword or merge; for merged notes keep the newer date. To renew a note, write today's date without a count, only on evidence from the swept conversation that you can name in the report. Reading the file, the fact's importance or how plausible it sounds is not evidence.

## Limits

A session starts with `owner.md` and this Titan's file, which share one limit. Each project's file has a limit of its own and arrives once per session or compaction, when a supplied card or incoming message names the project, its folder or a task ID. Open-card counts alone do not load it. Changes to supplied notes still arrive. Shared `workers.md` has its own limit of 5000 estimated tokens; workers still load it as before. Tokens are bytes / 3, without markers. The settings `titans.<titan>.memoryTokens` , `projects.<name>.memoryTokens` and `global.workersMemoryTokens` in `settings.json` hold a limit the owner changed.

The finish command does the archiving: it counts the pass on the dated notes this session had, moves the notes that are due to the archive, and over a limit archives the oldest aging notes until the file fits or none are left. Nothing is ever deleted. If a file is still over its limit, it refuses to finish until a card asks the owner about notes it quotes.

## Pass

1. Run `othrys titan inscribe start --titan <titan> --json`. Save the `milestone`, `after`, `through` and `memory` fields. `memory` lists each limit with its files, `tokens`, `limit`, `over` and `setting`. Read positions greater than `after` and at most `through`. The range starts at the last successful pass's saved position, or at the start of the log.
2. For an automatic request, first check the bounded new messages and task-card records in step 3. Only when neither contains anything lasting to save or evidence for a dated note, and nothing in `memory` is `over`, finish the existing pass immediately without editing memory. Otherwise read in full `owner.md`, this Titan's file, `workers.md`, the file of each project with a card in the range, and every file that is `over`. Start with an empty file for any path that does not exist.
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
7. Rewrite every file you read so that it ends shorter, not only the ones a finding lands in:
   - Merge notes that overlap and say each in as few words as a fresh agent needs, permanent ones too. Cut history: when something was tried, what it replaced, how a problem was found.
   - Take out task state and secrets, what the code or docs already say, and dated notes whose expiry has passed or that something newer replaced. Move a note that is still true to the narrowest file it applies to.
   - Leave the notes quoted in a question that still waits for the owner word for word as they are.
   - Never drop a unique current fact. What leaves for another reason than a copy elsewhere goes to the archive under its source file's section, with its marker and a one-line reason.
   - Give a new note that is not permanent its marker with today's date, and renew the dated notes this sweep confirmed.
   - Match the layout above: bullets under the right section, one fact each. When `archive.md` still holds a section that came from your own files, move it whole to `archive/titans/<titan>.md`: write it there first, check that it is there, then take it out. Leave a section of another Titan alone.
8. Run `othrys titan inscribe finish --titan <titan> --key <milestone> --through <through> --json` and keep its `memory` and `archived` fields. When it refuses because of a limit:
   - Shorten the named files further, or move notes for a single situation to a document, and finish again.
   - Only when nothing more can go, ask the owner on a card of that project, or on a new card without a worker: `othrys send --task <task> --to-owner --text "<question>" --idempotency-key <stable-key> --titan <titan>`. Quote the beginning of each note in question word for word, the first 40 characters (the whole note when it is shorter, at least 20), and offer to raise the limit, trim those notes or move them. Then finish again. While that card still waits for the owner, later passes finish on it, so never ask twice. A pending question about shared worker notes covers passes of every Titan. Carry out the answer once it comes.

   If any part of the sweep or save could not complete, run `othrys titan inscribe fail --titan <titan> --key <milestone> --error "<why>"` to preserve the previous sweep cursor.

## Report

For an automatic request, send no report to the owner; Othrys shows one plain milestone in the chat. If the owner has not joined the turn, end with `NO_REPLY` alone; answer any owner message normally. For an owner-requested pass, end with a short report the owner can read on a phone:

- One line per file you read: `unchanged`, `added`, `rewritten`, `archived` or `moved`, with what changed.
- Each limit before and after the pass, from the start and finish `memory` fields. If one is still exceeded, name the card that asks about it.
- What the finish command archived, from its `archived` field.
- Each finding you left out on purpose and why, when it is not obvious.
- Say whether it is safe to reset. Say yes only after the sweep, file saves and finish command all succeed. If anything is missing, name it.
