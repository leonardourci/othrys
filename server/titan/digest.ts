import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { titanDir } from '#core/home-migration.ts'
import { replaceFile } from '#store/storage.ts'
import { log } from '#core/diagnostics.ts'
import { memoryPath } from '#memory/files.ts'
import type { TitanState } from '#core/model.ts'
import type { Card } from '#tasks/model.ts'
import { unwatchedPullRequests } from '#tasks/delivery/following.ts'
import { taskReadiness } from '#tasks/dependencies.ts'
import { openAsks, askWording } from '#tasks/ask-state.ts'
import { queuePosition, workerQueue } from '#workers/queue.ts'
import { titanConfig } from './config.ts'
import { TITAN_CARD } from './identity.ts'
import { taskProjectGroup } from '#tasks/order.ts'
import { projectGroup } from '#projects/groups.ts'
import { cardStatus, currentState } from '#tasks/card-status.ts'
import { liveTask, rankOf, taskDone } from '#tasks/select.ts'
import { pendingPermissions } from '#workers/permission-rules.ts'

export const TEMPLATE_NUDGE = 'Titan dispatch uses the shipped template until you save rules in Settings'

const TASK_LIMIT = 40
const DIGEST_HASH_CHARS = 12
const DIGEST_CHECKPOINT_VERSION = 3
const SHARED_CHECKPOINT_LIMIT = 20
const DIGEST_CHECKPOINTS = 'digest-checkpoints.json'
const MEMORY_PART = 'memory:'
const PENDING_CARD = '-'.repeat(DIGEST_HASH_CHARS)

function memoryFileNotice({
  file,
  text,
  seen,
}: {
  file: string
  text: string
  seen: boolean
}): string {
  const path = memoryPath({ file })

  if (!text.trim()) {
    return `Memory file ${path} is empty; create it to save memory there.`
  }

  return seen
    ? `Memory file ${path} changed; reread it before relying on memory.`
    : `Memory file ${path} holds saved memory; read it before relying on memory.`
}

export const clip = ({
  text,
  size = 160,
}: {
  text: string
  size?: number
}) => {
  const clean = text.replace(
    /\s+/g,
    ' ',
  ).trim()

  return clean.length > size ? `${clean.slice(
    0,
    size - 1,
  )}…` : clean
}

const latestOwnerMessage = ({ card }: { card: Card }) =>
  card.replies?.findLast(reply => reply.worker && reply.text?.trim())

export function taskStateLines({
  state,
  card,
  queued = state,
  sessionsWithWorkingChild,
}: {
  state: TitanState
  card: Card
  // A caller that writes many cards works these two out once.
  queued?: TitanState
  sessionsWithWorkingChild?: ReadonlySet<string>
}): string[] {
  const status = cardStatus({
    card,
    cards: state.cards,
    sessions: state.sessions,
    sessionsWithWorkingChild,
  }).text
  const latest = currentState({
    card,
    workerOnly: true,
  })
  const ownerMessage = latestOwnerMessage({ card })
  const activity = card.sessionActivity ?? card.activity
  const worker = card.agent ? `${card.agent.provider} ${activity ?? 'idle'}` : 'no worker'
  const unwatched = unwatchedPullRequests({ card })
  const waiting = [
    ...taskReadiness({
      state,
      card,
    }).unmet.map(item => `${item.title} (${item.id}): ${item.reason}`),
    ...card.attention.filter(a => a.blocking && !a.answered).map(a => `${a.kind}${a.text ? ` "${clip({
      text: a.text,
      size: 100,
    })}"` : ''}`),
    ...pendingPermissions({ card }).map(p => `permission ${p.tool}`),
    ...openAsks({ card }).map(ask => `question ${ask.id} to ${ask.audience === 'owner' ? 'the owner' : 'you'} "${clip({
      text: askWording({ ask }).question,
      size: 100,
    })}"`),
  ]

  const lines = [
    `${card.id} · ${clip({
      text: card.title,
      size: 80,
    })} · ${taskColumn({
      state,
      card,
    })} · ${status} · ${worker}${card.parentId ? ` · under ${card.parentId}` : ''}`,
    ...(card.queue ? [
      `queue: next for ${card.queue.session}, position ${queuePosition({
        state: queued,
        card,
      })?.position}`,
    ] : []),
    ...(card.sessionIds?.[0] ? [
      `next tasks: ${workerQueue({
        state: queued,
        session: card.sessionIds[0],
      }).map(c => c.id)
        .join(', ') || 'none'}`,
    ] : []),
    ...(card.hold ? [`held for discussion: ${card.hold.reason}`] : []),
    ...(card.queueNote ? [`handoff: ${card.queueNote}`] : []),
    ...(waiting.length ? [`waiting: ${waiting.join('; ')}`] : []),
  ]

  if (ownerMessage?.text) {
    lines.push(`owner: ${clip({ text: ownerMessage.text })}`)
  }

  if (latest) {
    lines.push(`latest: ${clip({
      text: latest.text,
      size: 160,
    })}`)
  }

  if (unwatched.length) {
    lines.push(`unwatched pull request: ${unwatched.map(l => l.url).join(', ')} (no worker to wake with its news)`)
  }

  for (const link of card.links) {
    const details = [
      link.title,
      link.state,
      link.draft ? 'draft' : '',
      link.checks,
    ].filter(Boolean).join(', ')
    lines.push(`link: ${link.url}${details ? ` (${details})` : ''}`)
  }

  return lines
}

function taskColumn({
  state,
  card,
}: {
  state: TitanState
  card: Card
}): string {
  const group = taskProjectGroup({
    state,
    card,
  })

  if (group === 'ideas') {
    return 'Ideas'
  }

  const project = (state.projects ?? []).find(item => projectGroup({ project: item }).id === group)

  return project ? projectGroup({ project }).name : group
}

function digestParts({
  state,
  memory,
  setup,
  onlyTasks,
}: {
  state: TitanState
  memory: Map<string, string>
  setup: string[]
  onlyTasks?: string[]
}): Map<string, string> {
  const projectOrder = [
    'ideas',
    ...(state.projects ?? []).map(project => projectGroup({ project }).id),
  ]
  const tasks = Object.values(state.cards)
    .filter(card => card.id !== TITAN_CARD && liveTask({ card }))
    .filter(card => !onlyTasks || onlyTasks.includes(card.id))

  const place = ({ card }: { card: Card }) => {
    const position = projectOrder.indexOf(taskProjectGroup({
      state,
      card,
    }))

    return position < 0 ? projectOrder.length : position
  }

  const open = tasks.filter(card => !taskDone({ card }))
  const ordered = tasks.sort((
    a,
    b,
  ) => place({ card: a }) - place({ card: b }) || rankOf({ card: a }) - rankOf({ card: b }))
  const titan = state.cards[TITAN_CARD]
  const parts = new Map<string, string>()
  let setupText = setup.join('\n')

  if (!setupText.length) {
    setupText = 'Setup needed: none'
  }

  const attention = titan?.attention.filter(item => item.blocking && !item.answered) ?? []
  parts.set(
    'attention',
    attention.length ? `Your own chat waits on: ${attention.map(item => clip({ text: item.text ?? item.kind })).join('; ')}` : 'Your own chat has no pending permission requests.',
  )
  parts.set(
    'setup',
    setupText,
  )
  const groups = new Map([
    [
      'ideas',
      'Ideas',
    ],
  ])

  for (const project of state.projects ?? []) {
    const group = projectGroup({ project })

    if (!project.detached || tasks.some(card => card.project === project.name)) {
      groups.set(
        group.id,
        group.name,
      )
    }
  }

  for (const card of tasks) {
    const group = taskProjectGroup({
      state,
      card,
    })

    if (!groups.has(group)) {
      groups.set(
        group,
        group,
      )
    }
  }

  parts.set(
    'columns',
    [
      'Project columns (id · name · needs you / running / waiting / done):',
      ...[...groups].map(([
        id,
        name,
      ]) => {
        const members = tasks.filter(card => taskProjectGroup({
          state,
          card,
        }) === id)
        const counts = {
          asks: 0,
          working: 0,
          waiting: 0,
          done: 0,
        }

        for (const card of members) {
          const status = cardStatus({
            card,
            cards: state.cards,
            sessions: state.sessions,
          }).kind

          if (status === 'asks') {
            counts.asks++
          } else if (status === 'working') {
            counts.working++
          } else if (taskDone({ card })) {
            counts.done++
          } else {
            counts.waiting++
          }
        }

        return `- ${id} · ${name} · ${counts.asks} / ${counts.working} / ${counts.waiting} / ${counts.done}`
      }),
      'Counts include sub-tasks. Read titan.log or use the UI for project grouping and task order.',
    ].join('\n'),
  )
  const totals = new Map<string, number>()

  for (const card of open) {
    const status = cardStatus({
      card,
      cards: state.cards,
      sessions: state.sessions,
    })
    const label = status.text
    totals.set(
      label,
      (totals.get(label) ?? 0) + 1,
    )
  }

  let totalText = [...totals].map(([
    status,
    count,
  ]) => `${count} ${status}`).join(', ')

  if (!totals.size) {
    totalText = 'none'
  }

  parts.set(
    'totals',
    `Open cards: ${totalText}`,
  )

  for (const card of ordered) {
    parts.set(
      `task:${card.id}`,
      `- ${taskStateLines({
        state,
        card,
      }).join(' · ')}`,
    )
  }

  for (const [
    key,
    text,
  ] of memory) {
    parts.set(
      key,
      text,
    )
  }

  if (onlyTasks) {
    for (const key of parts.keys()) {
      if ([
        'attention',
        'setup',
        'columns',
        'memory',
      ].includes(key) || key.startsWith('memory:projects/') || key.startsWith('memory:titans/')) {
        parts.delete(key)
      }
    }

    parts.set(
      'scope',
      `Granted task context only: ${onlyTasks.join(', ')}. Other tasks are omitted.`,
    )
  }

  return parts
}

function digestHash({ text }: { text: string }): string {
  return createHash('sha256').update(text)
    .digest('base64url')
    .slice(
      0,
      DIGEST_HASH_CHARS,
    )
}

const checkpointsPath = ({ titanId }: { titanId: string }) => join(
  titanDir({ titanId }),
  DIGEST_CHECKPOINTS,
)

type DigestHashes = Record<string, string>
type DigestCheckpoints = Map<string, DigestHashes>

const digestHashPattern = new RegExp(`^[A-Za-z0-9_-]{${DIGEST_HASH_CHARS}}$`)

function parseDigestHashes({ value }: { value: unknown }): DigestHashes | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(
    value,
    'totals',
  )) {
    return undefined
  }

  const valid = Object.values(value).every(hash => typeof hash === 'string' && digestHashPattern.test(hash))

  return valid ? value as DigestHashes : undefined
}

function readCheckpointsOrEmpty({ titanId }: { titanId: string }): DigestCheckpoints {
  const checkpoints: DigestCheckpoints = new Map()
  let value: unknown

  try {
    value = JSON.parse(readFileSync(
      checkpointsPath({ titanId }),
      'utf8',
    ))
  } catch (error) {
    const missing = error instanceof Error && 'code' in error && error.code === 'ENOENT'

    if (!missing) {
      log({
        level: 'warn',
        operation: 'digest.checkpoint',
        name: 'read',
        titanId,
        error,
      })
    }

    return checkpoints
  }

  if (!value || typeof value !== 'object' || !('v' in value) || value.v !== DIGEST_CHECKPOINT_VERSION
    || !('digests' in value) || !value.digests || typeof value.digests !== 'object' || Array.isArray(value.digests)) {
    return checkpoints
  }

  for (const [
    id,
    hashes,
  ] of Object.entries(value.digests)) {
    const valid = parseDigestHashes({ value: hashes })

    if (valid && id === digestHash({ text: JSON.stringify(valid) })) {
      checkpoints.set(
        id,
        valid,
      )
    }
  }

  return checkpoints
}

function saveCheckpoint({
  titanId,
  id,
  parts,
  checkpoints,
}: {
  titanId: string
  id: string
  parts: DigestHashes
  checkpoints: DigestCheckpoints
}): void {
  checkpoints.delete(id)
  checkpoints.set(
    id,
    parts,
  )
  const kept = [...checkpoints].slice(-SHARED_CHECKPOINT_LIMIT)

  try {
    replaceFile({
      path: checkpointsPath({ titanId }),
      text: JSON.stringify({
        v: DIGEST_CHECKPOINT_VERSION,
        digests: Object.fromEntries(kept),
      }),
    })
  } catch (error) {
    log({
      level: 'warn',
      operation: 'digest.checkpoint',
      name: 'write',
      titanId,
      error,
    })
  }
}

export function titanDigest({
  titanId,
  records,
  state,
  memory,
  setup = [],
  previousDigest,
  checkpointed = false,
  onlyTasks,
}: {
  titanId: string
  records: string
  state: TitanState
  memory: Map<string, string>
  setup?: string[]
  previousDigest?: string
  checkpointed?: boolean
  onlyTasks?: string[]
}): string {
  const parts = digestParts({
    onlyTasks,
    state,
    memory,
    setup,
  })
  const previousId = previousDigest?.match(/^<othrys-digest\b[^>]* id="([A-Za-z0-9_-]+)"/)?.[1]
  const checkpoints = checkpointed || previousId ? readCheckpointsOrEmpty({ titanId }) : new Map()
  const before = previousId ? checkpoints.get(previousId) : undefined
  const omitUnstartedCards = !before && !onlyTasks
  const hashes: DigestHashes = {}
  const changed: string[] = []
  const cards: string[] = []
  let omitted = 0

  for (const [
    key,
    text,
  ] of parts) {
    const card = key.startsWith('task:') ? state.cards[key.slice('task:'.length)] : undefined
    const identity = card ? `task:${digestHash({ text: card.id })}` : key
    let fingerprint = text

    if (card) {
      const ownerMessage = latestOwnerMessage({ card })

      if (ownerMessage) {
        fingerprint += ownerMessage.id
      }
    }

    const hash = digestHash({ text: fingerprint })
    const previousHash = before?.[identity]

    if (card) {
      if (!previousHash && taskDone({ card })) {
        continue
      }

      const omitBacklogCard = omitUnstartedCards && !card.launch && cardStatus({
        card,
        cards: state.cards,
        sessions: state.sessions,
      }).kind === 'not-started'

      if (before && hash !== previousHash && cards.length >= TASK_LIMIT) {
        hashes[identity] = previousHash ?? PENDING_CARD
        omitted++
        continue
      }

      if (hash !== previousHash && !omitBacklogCard) {
        cards.push(text)
      }
    } else if (key.startsWith(MEMORY_PART)) {
      if (hash !== previousHash) {
        changed.push(memoryFileNotice({
          file: key.slice(MEMORY_PART.length),
          text,
          seen: Boolean(before),
        }))
      }
    } else if (text && hash !== previousHash && key !== 'totals') {
      changed.push(text)
    }

    hashes[identity] = hash
  }

  if (before) {
    for (const key of Object.keys(before)) {
      if (key.startsWith(MEMORY_PART) && !parts.has(key)) {
        const file = key.slice(MEMORY_PART.length)
        changed.push(`Memory file ${memoryPath({ file })} is no longer in your context.`)
      }
    }

    for (const card of Object.values(state.cards)) {
      if (onlyTasks && !onlyTasks.includes(card.id)) {
        continue
      }

      const key = `task:${digestHash({ text: card.id })}`

      if (before[key] && !parts.has(`task:${card.id}`)) {
        if (cards.length >= TASK_LIMIT) {
          hashes[key] = before[key]
          omitted++
        } else {
          cards.push(`- ${card.id} is no longer listed in this digest; read its task.log for its current state.`)
        }
      }
    }
  }

  let checkpoint = ''

  if (checkpointed) {
    const id = digestHash({ text: JSON.stringify(hashes) })
    saveCheckpoint({
      titanId,
      id,
      parts: hashes,
      checkpoints,
    })
    checkpoint = ` id="${id}"`
  }

  const config = titanConfig({
    state,
    id: titanId,
  })
  const lines = [
    `<othrys-digest titan="${titanId}"${checkpoint}>`,
    before ? 'Changes since your previous digest; unlisted context still applies.'
      : `Titan ${titanId} ("${config.name}"). ${records}`,
  ]

  lines.push(
    before ? 'Task cards (changed since your last turn):' : 'Task cards (all open cards):',
    ...cards,
  )

  const totals = parts.get('totals')

  if (totals && hashes.totals !== before?.totals) {
    lines.push(totals)
  }

  if (omitted) {
    lines.push(`${omitted} more changed cards. Read their task.log files for details.`)
  }

  lines.push(
    ...changed,
    '</othrys-digest>',
  )

  return lines.join('\n\n')
}
