import type { TitanState } from '#core/model.ts'
import type { Card, DoneCheck } from '#tasks/model.ts'
import { git } from '#projects/git.ts'
import { loadTitan } from '#core/store.ts'
import { withWriter } from '#core/writer.ts'
import { log } from '#core/diagnostics.ts'
import { titanEvent } from '#titan/titan.ts'
import { taskLanding } from './rule.ts'

const SHORT_SHA = 7

const running = new Set<string>()

export const hasActiveCopy = ({ card }: { card: Card }): boolean => card.copy?.state === 'active'

function uncheckedDoneLine({ card }: { card: Card }): {
  id: string
  text: string
} | undefined {
  const status = card.workerLog?.status

  if (status?.code !== 'done' || !hasActiveCopy({ card })) {
    return undefined
  }

  const id = `worker:${card.id}:${status.gen}:${status.off}`

  return card.doneCheck?.line === id ? undefined : {
    id,
    text: status.text,
  }
}

export function doneCheckText({ check }: { check: Pick<DoneCheck, 'head' | 'facts'> }): string {
  if (check.facts.length) {
    return check.facts.join('; ')
  }

  const head = check.head?.slice(
    0,
    SHORT_SHA,
  )

  return head ? `nothing missing at ${head}` : 'git could not resolve the copy head'
}

async function readLandingFacts({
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

  const facts: string[] = []
  const changes = await git({
    cwd,
    args: [
      '--no-optional-locks',
      'status',
      '--porcelain',
      '--untracked-files=normal',
      '--ignore-submodules=none',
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

  if (!head.ok) {
    facts.push('git could not resolve the copy head')
  }

  if (rule?.landing === 'pr' && head.ok) {
    const originBranches = await git({
      cwd,
      args: [
        'for-each-ref',
        '--contains',
        head.out,
        '--format=%(refname) %(symref)',
        'refs/remotes/origin/',
      ],
    })

    const originHasBranch = originBranches.out.split('\n').some(ref => {
      const [
        name,
        symbolicTarget,
      ] = ref.split(' ')

      return name && !symbolicTarget
    })

    if (!originBranches.ok) {
      facts.push('git could not read origin branches')
    } else if (!originHasBranch) {
      facts.push(`head ${head.out.slice(
        0,
        SHORT_SHA,
      )} is on no origin branch`)
    }
  }

  if (rule?.landing === 'pr' && !card.links.some(link => link.kind === 'github_pr')) {
    facts.push('no pull request is linked')
  }

  return {
    head: head.ok ? head.out : undefined,
    facts,
  }
}

export async function checkDone({
  titanId,
  task,
}: {
  titanId: string
  task: string
}): Promise<void> {
  const state = loadTitan({ titanId }).state
  const card = state.cards[task]
  const line = card && uncheckedDoneLine({ card })

  if (!card?.copy || !line) {
    return
  }

  const copyPath = card.copy.path
  const key = `${titanId}\0${line.id}`

  if (running.has(key)) {
    return
  }

  running.add(key)

  try {
    let found: Pick<DoneCheck, 'head' | 'facts'>

    try {
      found = await readLandingFacts({
        state,
        card,
        cwd: copyPath,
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

        if (!current || uncheckedDoneLine({ card: current })?.id !== line.id) {
          return
        }

        const facts = current.copy?.path === copyPath
          ? found
          : { facts: ['the active copy changed during the git check'] }
        const decision = titanEvent({
          state: writer.state,
          cardId: task,
          meta: {
            id: `${line.id}:done-check`,
            actor: 'othrys',
            at: new Date().toISOString(),
          },
          change: {
            type: 'task.done-checked',
            data: {
              line: line.id,
              text: line.text,
              ...facts,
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
