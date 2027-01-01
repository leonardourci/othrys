import { clip } from '#oracle/text.ts'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { titanDir } from '#store/home-migration.ts'
import { replaceFile } from '#store/storage.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { memoryPath } from '#memory/files.ts'
import { titanMemory, memoryParts } from './digest-memory.ts'
import { memoryGroups } from '#memory/limits.ts'
import { changedMemoryText, memoryContextParts, memorySourceHashes, MEMORY_SOURCE } from '#memory/context.ts'
import type { TitanState } from '#store/model.ts'
import type { Card } from '#tasks/model.ts'
import type { Link, Outcome } from '#tasks/delivery/model.ts'
import { unwatchedPullRequests } from '#tasks/delivery/following.ts'
import { taskReadiness } from '#tasks/dependencies.ts'
import { queuePosition, workerQueue } from '#workers/queue.ts'
import { ownerWords } from '#chat/owner-words.ts'
import { pendingSteering } from '#messages/steering.ts'
import { titanConfig } from './config.ts'
import { ownerActor } from './actors.ts'
import { TITAN_CARD } from './identity.ts'
import { taskProjectGroup } from '#tasks/order.ts'
import { projectGroup } from '#projects/groups.ts'
import { fullModelName } from '#accounts/model-catalog.ts'
import { declaredWaitDeadline } from '#tasks/worker-wait.ts'
import { cardStatus, currentState, type CardStatus } from '#tasks/card-status.ts'
import { liveTask, rankOf, taskDone } from '#tasks/select.ts'

const TASK_LIMIT = 40
const OWNER_WORDS_LIMIT = 2000
const DIGEST_HASH_CHARS = 12
const DIGEST_CHECKPOINT_VERSION = 3
const SHARED_CHECKPOINT_LIMIT = 20
const DIGEST_CHECKPOINTS = 'digest-checkpoints.json'
const MEMORY_PART = 'memory:'
const PENDING_CARD = '-'.repeat(DIGEST_HASH_CHARS)

const latestOwnerMessage = ({ card }: { card: Card }) =>
  card.replies?.findLast(reply => reply.worker && reply.text?.trim())

function overdueSuffix({
  card,
  working,
}: {
  card: Card
  working: boolean
}): string {
  const line = card.workerLog?.latest

  if (line?.code !== 'waiting' || working || card.needsYou || taskDone({ card })) {
    return ''
  }

  const deadline = declaredWaitDeadline({ line })

  return Date.now() >= deadline ? ` (overdue since ${new Date(deadline).toISOString()})` : ''
}

function workerWord({
  status,
  activity,
}: {
  status: CardStatus
  activity?: string
}): string {
  if (status.kind === 'working') {
    return 'working'
  }

  if (activity === 'working') {
    return status.kind === 'needs-you' ? 'working' : 'idle'
  }

  return activity ?? 'idle'
}

function outcomeLine({ outcome }: { outcome: Outcome }): string {
  if (!outcome.note) {
    return `outcome: ${outcome.state}`
  }

  return `outcome: ${outcome.state} · ${clip({ text: outcome.note })}`
}

const isSettledPullRequest = ({ link }: { link: Link }) => link.kind === 'github_pr'
  && (link.state === 'merged' || link.state === 'closed')

const linkIdentity = ({
  card,
  link,
}: {
  card: Card
  link: Link
}) => `pr:${digestHash({ text: `${card.id} ${link.url}` })}`

const settledStateHash = ({ link }: { link: Link }) => digestHash({ text: link.state ?? '' })

function settledCount({ links }: { links: Link[] }): string[] {
  return ([
    'merged',
    'closed',
  ] as const).flatMap(settled => {
    const count = links.filter(link => link.state === settled).length

    return count ? [`${count} ${settled}`] : []
  })
}

const unheardMessages = ({
  card,
  conversation,
}: {
  card: Card
  conversation: boolean
}) => pendingSteering({ card })
  .filter(message => card.replies?.some(reply => reply.id === message.reply && reply.state === 'queued'))
  .filter(message => conversation || !ownerActor({ actor: message.actor }))

export function taskStateLines({
  state,
  card,
  links = card.links,
  queued = state,
  conversation = true,
}: {
  state: TitanState
  card: Card
  links?: Link[]
  queued?: TitanState
  conversation?: boolean
}): string[] {
  const status = cardStatus({
    card,
    cards: state.cards,
    sessions: state.sessions,
  })
  const latest = currentState({
    card,
    workerOnly: true,
  })
  const ownerMessage = conversation ? latestOwnerMessage({ card }) : undefined
  const progressNote = card.workerLog?.latest.code === 'note'
  const activity = card.sessionActivity ?? card.activity
  const worker = card.agent ? `${card.agent.provider} ${workerWord({
    status,
    activity,
  })}` : 'no worker'
  const unwatched = unwatchedPullRequests({ card })
  const waiting = [
    ...taskReadiness({
      state,
      card,
    }).unmet.map(item => `${item.title} (${item.id}): ${item.reason}`),
    ...card.needsYou ? [`needs you: ${clip({ text: card.needsYou.text })}`] : [],
  ]

  const lines = [
    `${card.id} · ${clip({
      text: card.title,
      size: 80,
    })} · ${taskColumn({
      state,
      card,
    })} · ${status.text} · ${worker}${card.parentId ? ` · under ${card.parentId}` : ''}`,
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
    ...(card.turnError && card.stopCause === 'failed' ? [
      `turn failed: ${clip({
        text: card.turnError,
        size: 300,
      })}`,
    ] : []),
    ...(card.outcome ? [outcomeLine({ outcome: card.outcome })] : []),
    ...(card.pause ? [`paused: ${card.pause.reason}`] : []),
    ...(card.queueNote ? [`handoff: ${card.queueNote}`] : []),
    ...(waiting.length ? [`waiting: ${waiting.join('; ')}`] : []),
    ...unheardMessages({
      card,
      conversation,
    }).map(({
      id,
      source,
      text,
    }) => `not heard by the worker yet: ${id} from ${source}, "${clip({ text })}"`),
  ]

  const record = card.launch?.record

  if (record) {
    const level = record.level ? `, level ${record.level}` : ''
    const model = record.model ? fullModelName({ model: record.model }) : 'harness default model'
    lines.push(`agent: ${model}, effort ${record.effort ?? 'harness default'}, account ${record.account}${level}${record.once ? ', one-off outside this Titan’s folders and accounts' : ''}`)

    if (record.skipped.length) {
      lines.push(`skipped: ${record.skipped.map(item => `${item.who} (${item.reason})`).join('; ')}`)
    }

    if (record.warnings?.length) {
      lines.push(`warnings: ${record.warnings.join('; ')}`)
    }

    if (record.ownerQuote) {
      lines.push(`owner quote: ${clip({ text: ownerWords({ text: record.ownerQuote }) })}`)
    }

    if (record.lastGood.length) {
      lines.push(`quota unreadable, last good reading used: ${record.lastGood.map(item => `${item.account} read ${item.readAt}`).join('; ')}`)
    }
  }

  if (ownerMessage?.text) {
    lines.push(`owner: ${clip({
      text: ownerWords({ text: ownerMessage.text }),
      size: OWNER_WORDS_LIMIT,
    })}`)
  }

  if (latest && (conversation || !progressNote)) {
    lines.push(`latest: ${clip({
      text: latest.text,
      size: 160,
    })}${overdueSuffix({
      card,
      working: status.kind === 'working',
    })}`)
  }

  if (unwatched.length) {
    lines.push(`unwatched pull request: ${unwatched.map(l => l.url).join(', ')} (no worker to wake with its news)`)
  }

  for (const drawing of card.drawings ?? []) {
    lines.push(`drawing: ${drawing.title}, version ${drawing.versions.at(-1)?.number}`)
  }

  for (const link of links) {
    const details = [
      link.title,
      link.state,
      link.draft ? 'draft' : '',
      link.checks,
    ].filter(Boolean).join(', ')
    lines.push(`link: ${link.url}${details ? ` (${details})` : ''}`)
  }

  const counted = settledCount({ links: card.links.filter(link => !links.includes(link)) })

  if (counted.length) {
    lines.push(`more pull requests: ${counted.join(', ')} (listed in state.md)`)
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
  const parts = new Map<string, string>()
  let setupText = setup.join('\n')

  if (!setupText.length) {
    setupText = 'Setup needed: none'
  }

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
          needsYou: 0,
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

          if (status === 'needs-you') {
            counts.needsYou++
          } else if (status === 'working') {
            counts.working++
          } else if (taskDone({ card })) {
            counts.done++
          } else {
            counts.waiting++
          }
        }

        return `- ${id} · ${name} · ${counts.needsYou} / ${counts.working} / ${counts.waiting} / ${counts.done}`
      }),
      "Counts include sub-tasks. Read state.md in projects/<project>/tasks/<task>/ for project tasks or projects/ideas/tasks/<task>/ (older ones: titans/<titan>/ideas/<task>/) for tasks without a project (a task folder is named <YYYY-MM-DD>-<HHMM>--<uuid>, or by the task id for older tasks, and a sub-task's folder is inside its parent's subtasks/).",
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
        conversation: false,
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
type DigestCheckpoint = {
  hashes: DigestHashes
  memory: Record<string, string>
}
type DigestCheckpoints = Map<string, DigestCheckpoint>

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

function readCheckpointFile({ titanId }: { titanId: string }): DigestCheckpoints {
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
      const memory: Record<string, string> = {}
      const savedMemory = 'memory' in value && value.memory && typeof value.memory === 'object'
        ? (value.memory as Record<string, unknown>)[id] : undefined

      if (savedMemory && typeof savedMemory === 'object' && !Array.isArray(savedMemory)) {
        for (const [
          key,
          text,
        ] of Object.entries(savedMemory)) {
          if (key.startsWith(MEMORY_PART) && typeof text === 'string' && digestHash({ text }) === valid[key]) {
            memory[key] = text
          }
        }
      }

      checkpoints.set(
        id,
        {
          hashes: valid,
          memory,
        },
      )
    }
  }

  return checkpoints
}

const checkpointCache = new Map<string, DigestCheckpoints>()
const pendingCheckpointWrites = new Set<string>()

function readCheckpointsOrEmpty({ titanId }: { titanId: string }): DigestCheckpoints {
  const path = checkpointsPath({ titanId })
  const cached = checkpointCache.get(path)

  if (cached) {
    return cached
  }

  const read = readCheckpointFile({ titanId })
  checkpointCache.set(
    path,
    read,
  )

  return read
}

function writeCheckpoints({
  titanId,
  path,
  checkpoints,
}: {
  titanId: string
  path: string
  checkpoints: DigestCheckpoints
}): void {
  pendingCheckpointWrites.delete(path)

  try {
    replaceFile({
      path,
      text: JSON.stringify({
        v: DIGEST_CHECKPOINT_VERSION,
        digests: Object.fromEntries([...checkpoints].map(([
          id,
          checkpoint,
        ]) => [
          id,
          checkpoint.hashes,
        ])),
        memory: Object.fromEntries([...checkpoints].map(([
          id,
          checkpoint,
        ]) => [
          id,
          checkpoint.memory,
        ])),
      }),
    })
  } catch (error) {
    checkpointCache.delete(path)
    log({
      level: 'warn',
      operation: 'digest.checkpoint',
      name: 'write',
      titanId,
      error,
    })
  }
}

function saveCheckpoint({
  titanId,
  id,
  parts,
  memory,
  checkpoints,
}: {
  titanId: string
  id: string
  parts: DigestHashes
  memory: Record<string, string>
  checkpoints: DigestCheckpoints
}): void {
  checkpoints.delete(id)
  checkpoints.set(
    id,
    {
      hashes: parts,
      memory,
    },
  )
  const beyondLimit = [...checkpoints.keys()].slice(
    0,
    -SHARED_CHECKPOINT_LIMIT,
  )

  for (const key of beyondLimit) {
    checkpoints.delete(key)
  }

  const path = checkpointsPath({ titanId })

  if (pendingCheckpointWrites.has(path)) {
    return
  }

  pendingCheckpointWrites.add(path)
  setImmediate(() => writeCheckpoints({
    titanId,
    path,
    checkpoints,
  }))
}

const digestId = ({ digest }: { digest?: string }) =>
  digest?.match(/^<othrys-digest\b[^>]* id="([A-Za-z0-9_-]+)"/)?.[1]

export function suppliedMemory({
  titanId,
  previousDigest,
}: {
  titanId: string
  previousDigest?: string
}): string[] {
  const id = digestId({ digest: previousDigest })
  const memory = id ? readCheckpointsOrEmpty({ titanId }).get(id)?.memory : undefined

  return Object.keys(memory ?? {}).map(key => key.slice(MEMORY_PART.length))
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
  removedParts,
  text,
  snapshot = false,
}: {
  titanId: string
  records: string
  state: TitanState
  memory: Map<string, string>
  setup?: string[]
  previousDigest?: string
  checkpointed?: boolean
  onlyTasks?: string[]
  text?: string
  snapshot?: boolean
  removedParts?: ReadonlyMap<string, string>
}): string {
  const parts = digestParts({
    onlyTasks,
    state,
    memory,
    setup,
  })
  const previousId = digestId({ digest: previousDigest })
  const checkpoints = checkpointed || previousId ? readCheckpointsOrEmpty({ titanId }) : new Map()
  const previous = previousId ? checkpoints.get(previousId) : undefined
  const before = snapshot ? undefined : previous?.hashes
  const omitUnstartedCards = !before && !onlyTasks
  const hashes: DigestHashes = {}
  const changed: string[] = []
  const cards: string[] = []
  const suppliedTasks: string[] = []
  let omitted = 0

  for (const [
    key,
    text,
  ] of parts) {
    const card = key.startsWith('task:') ? state.cards[key.slice('task:'.length)] : undefined
    const identity = card ? `task:${digestHash({ text: card.id })}` : key
    const hash = digestHash({ text })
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

        for (const link of card.links) {
          const linkKey = linkIdentity({
            card,
            link,
          })

          if (before[linkKey]) {
            hashes[linkKey] = before[linkKey]
          }
        }

        omitted++
        continue
      }

      const settled = card.links.filter(link => isSettledPullRequest({ link }))
      const seenBefore = previousHash !== undefined && previousHash !== PENDING_CARD
      const news = settled.filter(link => seenBefore
        && before?.[linkIdentity({
          card,
          link,
        })] !== settledStateHash({ link }))

      if (hash !== previousHash && !omitBacklogCard) {
        suppliedTasks.push(card.id)
        cards.push(`- ${taskStateLines({
          state,
          card,
          links: card.links.filter(link => !settled.includes(link) || news.includes(link)),
          conversation: false,
        }).join(' · ')}`)
      }

      for (const link of settled) {
        hashes[linkIdentity({
          card,
          link,
        })] = settledStateHash({ link })
      }
    } else if (text && hash !== previousHash && key !== 'totals') {
      changed.push(text)
    } else if (!text && previousHash && hash !== previousHash) {
      const removal = removedParts?.get(key)

      if (removal) {
        changed.push(removal)
      }
    }

    hashes[identity] = hash
  }

  const memoryFiles = titanMemory({
    titanId,
    state,
    supplied: suppliedMemory({
      titanId,
      previousDigest,
    }),
    tasks: suppliedTasks,
    text,
    onlyOwner: onlyTasks !== undefined,
  })

  const savedMemory = memoryParts({ memory: memoryFiles })
  const instructions = savedMemory.get('memory')!

  if (!onlyTasks) {
    const hash = digestHash({ text: instructions })
    hashes.memory = hash

    if (hash !== before?.memory) {
      changed.push(instructions)
    }
  }

  const selectedMemory = memoryGroups({
    titanId,
    state,
  }).flatMap(({
    files,
    limit,
  }) => [
    ...memoryContextParts({
      memory: memoryFiles.filter(({ file }) => files.includes(file)),
      tokens: limit,
    }),
  ])
  const sources = memorySourceHashes({ memory: memoryFiles })

  for (const [
    key,
    source,
  ] of sources) {
    hashes[key] = digestHash({ text: source })
  }

  for (const [
    key,
    text,
  ] of selectedMemory) {
    parts.set(
      key,
      text,
    )
    const hash = digestHash({ text })
    const previousHash = before?.[key]

    const file = key.slice(MEMORY_PART.length)
    const source = `${MEMORY_SOURCE}${file}`
    const changedSource = before?.[source] !== undefined && before[source] !== hashes[source]

    if (hash !== previousHash || changedSource) {
      const change = changedMemoryText({
        file,
        text,
        saved: savedMemory.get(key) ?? '',
        before: snapshot ? undefined : previous?.memory[key],
        changedSource,
      })

      if (change) {
        changed.push(change)
      }
    }

    hashes[key] = hash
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
      memory: Object.fromEntries([...parts].filter(([key]) => key.startsWith(MEMORY_PART))),
      checkpoints,
    })
    checkpoint = ` id="${id}"`
  }

  const config = titanConfig({
    state,
    id: titanId,
  })
  const lines = [
    `<othrys-digest titan="${titanId}"${checkpoint}${before ? '' : ' full="true"'}>`,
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
