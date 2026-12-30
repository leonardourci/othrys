import { ranInReleasedCopy } from '#projects/copy-pool.ts'
import { recordContext } from '#titan/file-context.ts'
import { OTHRYS_ROOT } from '#store/installation.ts'
import { workerTaskDir } from '#messages/worker-log.ts'
import { runForClient, requestEnv, requestCwd } from '#cli/request-context.ts'
import { ORCHESTRATE_SKILL, REPORT_PROGRESS_SKILL } from '#setup/skill-names.ts'
import { taskInstructions } from '#tasks/owner-ask.ts'
import { taskTempFolder } from '#tasks/temp-folder.ts'
import { deslopOn } from '#deslop/switch.ts'
import { usesDeslop } from '#deslop/uses-deslop.ts'
import { projectWorkerContext } from '#projects/context.ts'
import { projectsFor } from '#projects/read.ts'
import { memoryDir } from '#memory/files.ts'
import { WORKERS_FILE } from '#memory/names.ts'
import { workerMemoryContext } from '#memory/worker-context.ts'
import { READINESS_INSTRUCTIONS, taskStops } from '#tasks/delivery/rule.ts'
import { dirname, join } from 'node:path'
import { currentState } from '#tasks/card-status.ts'
import type { Card } from '#tasks/model.ts'
import { sessionId } from './session-attachments.ts'
import { loadTitan } from '#store/store.ts'

export const CONTINUE_STOPPED_WORK = 'Read the current task state and continue the work that was stopped.'

const TITAN_SKILL = join(
  OTHRYS_ROOT,
  'skills',
  ORCHESTRATE_SKILL,
  'SKILL.md',
)

function workerPrompt({
  titanId,
  id,
  title,
}: {
  titanId: string
  id: string
  title: string
}): string {
  return `You are the Othrys worker for task ${id} "${title}" on Titan ${titanId}.`
}

function tempFolderLines({ task }: { task: string }): string[] {
  const folder = taskTempFolder({ task })

  if (!folder) {
    return []
  }

  return [
    `Your temp folder is "${folder}", and TMPDIR points to it. Make scratch folders, extra checkouts and downloads there and nowhere else in the system's temp folder, and set TMPDIR for jobs you start in tmux, which do not get it by themselves. `
    + 'It belongs to this task only and may be deleted once the task is closed, and the system itself may empty old temp files after some days. Keep anything worth keeping, such as notes, results and logs, in the task folder or in documents/.',
  ]
}

const DESLOP_LINE = 'This project reviews its changes with deslop. Start it with --detach directly after pushing, never under heavy-run and without a watcher of your own: it waits for the repository\'s CI checks, and Othrys wakes you when it passes, asks something, fails or stops. Then run `othrys task status waiting "deslop on <pull request>"` and end your turn. Use deslop answer for routine questions, including those tagged [blocker], even if the project instructions leave the procedure open. Ask Titan about unsettled product or design choices.'

const DESLOP_OFF_LINE = 'deslop is switched off for this task. Do not run it, also where the project\'s instructions ask for it.'

const DRAWINGS_HINT = 'Othrys can show drawings. Before making one, run `othrys drawings` and look for a matching title and description; open only a match. Publish with `--description "what it shows"`. When something is easier to see than to read, or the owner asks for something visual, you can write an HTML page and run `othrys drawing --page <file.html>`: it opens on your task, and what the owner marks and writes on it reaches you as a message. Every drawing works in light and dark and on a computer and a phone. A picture or a small drawing in the chat is just as fine.'

function workerHeader({
  titanId,
  id,
  stops = [],
  deslop,
}: {
  titanId: string
  id: string
  stops?: string[]
  deslop?: 'on' | 'off'
}): string {
  const sharedWorkerRules = join(
    memoryDir(),
    WORKERS_FILE,
  )

  return [
    `<othrys-worker task="${id}" titan="${titanId}">`,
    `You are a worker that Titan supervises on Othrys Titan ${titanId}, for task ${id} only.`,
    `Follow the ${REPORT_PROGRESS_SKILL} skill when it is installed.`,
    'Report with one command: `othrys task status <done|needs-you|blocked> "<text>" --about <kind>`, `othrys task status waiting "<what>" [--until <ISO time or minutes>]`, `othrys task note "<text>" --about <kind>` for progress, `othrys task link <url or document path> "<label>"`, or `othrys task reply "<text>" --about <kind>` to wake Titan with a message.',
    'The kind says what the text is about: decision, learning, next (work left to do) or update (anything else). Without it the report is refused. The card\'s Activity lists each kind, so quote the owner when a decision is theirs. Give the kind on reports you make anyway, never report only for it.',
    `Each command appends its line to "${workerTaskDir({
      titanId,
      task: id,
    })}/worker.log". Only when the command cannot reach Othrys, append the line yourself, such as "done: Decision: <text>" or "waiting: <what> until <time>".`,
    'End every turn on a done, needs-you, blocked or waiting status. Wait on "Titan: <what>" after a question to Titan, on "owner: <what>" for the owner\'s feedback and on "<what>" for other things; ordinary waits get one check at until, or after four hours without it. Always wait for CI in the foreground because nothing wakes you when it finishes. Othrys observes running and idle automatically.',
    ...deslop ? [deslop === 'on' ? DESLOP_LINE : DESLOP_OFF_LINE] : [],
    recordContext({
      titanId,
      task: id,
    }),
    'When an ID-only steering notice arrives, read the full instruction in these files, then use its supplied othrys task ack action for each exact ID and assignment. Acknowledge only what you read; keep the same IDs on retries. A read receipt never means completed work.',
    "Before changing anything, read your project's AGENTS.md, CLAUDE.md and CONTRIBUTING.md when present, and its skills under .agents/skills, .claude/skills and skills/. Follow them over generic habits, and use the project's skills for the jobs they cover.",
    'Scope: work inside your current folder, the task\'s own copy, and on nothing outside this task.',
    'Authority: run routine commands (reading, building, testing, linting, committing on your own branch) without asking. Workers run with full access and ask for decisions in plain text; built-in user-input tools are disabled.',
    'Ask Titan, never the owner, with `othrys task reply "<question>" --about <kind>` about procedural questions your project\'s instructions leave open, product or architecture choices the owner\'s ask leaves unsettled, proposed departures from an approved design, merges, destructive actions, writes to shared or production systems, and work outside this task. A plan for Titan goes the same way. This wakes Titan; then end the turn on `othrys task status waiting "Titan: <what>"`. Wait for a response before dependent work; continue independent, already-authorized work.',
    'Use the needs-you status only for what the owner alone can decide or do, such as a sign-in, money, a real release or a choice of taste. It marks the card for the owner; Titan hears of it but does not answer you. Your next report or the next message to you clears it.',
    `Run heavy local jobs (suites, builds, emulators) through heavy-run, as the shared worker rules describe. Before asking Titan for permission or starting a long or heavy job, read the shared worker rules at "${sharedWorkerRules}" if the file exists. This read is allowed outside your task folder.`,
    ...tempFolderLines({ task: id }),
    'To show a picture in the chat, write its path in your message, such as documents/<name>.png: the picture itself shows. Keep it in the home\'s documents/ folder, or in documents/ or pictures/ of your task folder and write its full path.',
    DRAWINGS_HINT,
    READINESS_INSTRUCTIONS,
    ...stops,
    '</othrys-worker>',
  ].join('\n')
}

// A worker that replaces a lost session picks up its work from the same folder.
function replacingNote({
  card,
  replacing,
}: {
  card: Card
  replacing: string
}): string {
  const lines = [`This start continues from session ${replacing} in the existing folder; keep its work and pick up where it stopped.`]

  const latest = currentState({ card })

  if (latest) {
    lines.push(`Latest worker update: ${latest.text}`)
  }

  return lines.join(' ')
}

export function previousSessionNote({
  titanId,
  card,
}: {
  titanId: string
  card: Card
}): string | undefined {
  if (ranInReleasedCopy({ card }) || (!card.agent && card.copy)) {
    return [
      'This is a fresh session without the previous conversation. Read the card record first: state.md.',
      `Then read what was decided, learned and left to do: \`othrys task activity ${card.id} --titan ${titanId} --about decision,learning,next\`; without --about it lists everything the card's Activity shows.`,
      'Only for what this message needs and Activity does not say, read the history, in small pieces; never read the whole conversation at once.',
      `Use \`othrys task history ${card.id} --titan ${titanId} --limit 20\` for events and transcript paths; request another page with its --before cursor only if needed.`,
      'The card\'s task.log, activity.log and worker.log also hold its history. For those files or a transcript, use `dd if="<path>" bs=8192 count=1 skip=0` for one byte window, increasing skip only as needed; never cat or an unbounded tail.',
    ].join(' ')
  }

  if (!card.agent) {
    return undefined
  }

  const { transcriptPath } = card.agent

  return [
    recordContext({
      titanId,
      task: card.id,
    }),
    `Continue the work of the previous session ${JSON.stringify(sessionId({ agent: card.agent }))}. Read the task's state.md, its worker.log and the changes in your folder first.`,
    transcriptPath && `Its transcript ${JSON.stringify(transcriptPath)} can be very long: look there only for what is still missing, newest part first, and do not read it whole.`,
  ].filter(Boolean).join(' ')
}

export async function taskPrompt({
  titanId,
  card,
  prompt,
  replacing,
}: {
  titanId: string
  card: Card
  prompt?: string
  replacing?: string
}): Promise<string> {
  return runForClient({
    identity: {
      ...requestEnv(),
      OTHRYS_ACTOR: `worker:${card.id}`,
      OTHRYS_TITAN: titanId,
      OTHRYS_TASK: card.id,
    },
    cwd: requestCwd(),
    run: async () => {
      const instructions = prompt ?? workerPrompt({
        titanId,
        id: card.id,
        title: card.title,
      })
      const state = loadTitan({ titanId }).state
      const inUse = usesDeslop({
        project: projectsFor({ state }).find(({ name }) => name === card.project),
      })
      const wanted = deslopOn({
        titanId,
        card,
      }) ? 'on' : 'off'
      const header = workerHeader({
        titanId,
        id: card.id,
        stops: taskStops({
          state,
          card,
        }),
        deslop: inUse ? wanted : undefined,
      })

      let progress: string | undefined

      if (replacing) {
        progress = replacingNote({
          card,
          replacing,
        })
      }

      return [
        header,
        projectWorkerContext({
          state,
          project: card.project,
        }),
        workerMemoryContext({
          titanId,
          task: card.id,
        }),
        taskInstructions({ card }),
        instructions,
        progress,
      ].filter(Boolean).join('\n\n')
    },
  })
}

export const titanPrompt = ({ titanId }: { titanId: string }) =>
  `You are Titan, the orchestrator of the Othrys Titan "${titanId}". Read ${TITAN_SKILL} and follow it; the skills it names are beside it in ${dirname(dirname(TITAN_SKILL))}. `
  + recordContext({ titanId })
