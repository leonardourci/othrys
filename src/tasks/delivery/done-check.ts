import type { TitanState } from '#app/model.ts'
import type { Card, DoneCheck } from '#tasks/model.ts'
import { git } from '#projects/git.ts'
import { loadTitan } from '#app/store.ts'
import { withWriter } from '#app/writer.ts'
import { log } from '#app/diagnostics.ts'
import { titanEvent } from '#titan/titan.ts'
import { taskLanding } from './rule.ts'

const SHORT_SHA = 7

const running = new Set<string>()

// A done line on a task with an active copy wakes Titan once git has been read for it.
export const doneCheckable = ({ card }: { card: Card }): boolean => card.copy?.state === 'active'

// The worker's latest done line that git has not been read for yet, by the id its worker-line event has.
function uncheckedDone({ card }: { card: Card }): string | undefined {
  const status = card.workerLog?.status

  if (status?.code !== 'done' || !doneCheckable({ card })) {
    return undefined
  }

  const line = `worker:${card.id}:${status.gen}:${status.off}`

  return card.doneCheck?.line === line ? undefined : line
}

// What Titan reads beside the done line.
export function doneCheckText({ check }: { check: Pick<DoneCheck, 'head' | 'facts'> }): string {
  if (check.facts.length) {
    return check.facts.join('; ')
  }

  return `nothing missing at ${check.head?.slice(
    0,
    SHORT_SHA,
  ) ?? 'the copy head'}`
}

// What the copy lacks for the task's landing rule: uncommitted work, a head no origin branch holds, no pull request.
async function readFacts({
  state,
  card,
  cwd,
}: {
  state: TitanState
  card: Card
  cwd: string
}): Promise<Pick<DoneCheck, 'head' | 'facts'>> {
  const head = await git({
    cwd,
    args: [
      'rev-parse',
      '--verify',
      'HEAD^{commit}',
    ],
  })

  if (!head.ok) {
    return { facts: ['the copy has no commit'] }
  }

  const facts: string[] = []
  const changes = await git({
    cwd,
    args: [
      'status',
      '--porcelain',
    ],
  })

  if (!changes.ok) {
    facts.push('git could not read the copy')
  } else if (changes.out) {
    facts.push('uncommitted changes in the copy')
  }

  const rule = taskLanding({
    state,
    card,
  })

  if (rule?.landing === 'pr') {
    // A push updates the copy's remote-tracking refs, so no fetch is needed.
    const pushed = await git({
      cwd,
      args: [
        'for-each-ref',
        '--contains',
        head.out,
        '--format=%(refname)',
        'refs/remotes/origin',
      ],
    })

    if (!pushed.out) {
      facts.push(`head ${head.out.slice(
        0,
        SHORT_SHA,
      )} is on no origin branch`)
    }

    if (!card.links.some(link => link.kind === 'github_pr')) {
      facts.push('no pull request is linked')
    }
  }

  return {
    head: head.out,
    facts,
  }
}

// Reads git for the task's unchecked done line and records what it found; that record wakes Titan.
export async function checkDone({
  titanId,
  task,
}: {
  titanId: string
  task: string
}): Promise<void> {
  const state = loadTitan({ titanId }).state
  const card = state.cards[task]
  const line = card && uncheckedDone({ card })
  const key = `${titanId}\0${line}`

  if (!card?.copy || !line || running.has(key)) {
    return
  }

  running.add(key)

  try {
    let found: Pick<DoneCheck, 'head' | 'facts'>

    try {
      found = await readFacts({
        state,
        card,
        cwd: card.copy.path,
      })
    } catch (error) {
      log({
        level: 'warn',
        operation: 'done check',
        titanId,
        taskId: task,
        error,
      })
      found = { facts: ['git could not read the copy'] }
    }

    await withWriter({
      titanId,
      fn: ({ writer }) => {
        const current = writer.state.cards[task]

        if (!current || uncheckedDone({ card: current }) !== line) {
          return
        }

        const decision = titanEvent({
          state: writer.state,
          cardId: task,
          meta: {
            id: `${line}:done-check`,
            actor: 'othrys',
            at: new Date().toISOString(),
          },
          change: {
            type: 'task.done-checked',
            data: {
              line,
              text: current.workerLog!.status!.text,
              ...found,
            },
          },
        })

        if ('event' in decision) {
          writer.append({ event: decision.event })
        }
      },
    })
  } finally {
    running.delete(key)
  }
}
