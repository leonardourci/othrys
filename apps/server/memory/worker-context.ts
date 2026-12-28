import { createHash } from 'node:crypto'
import { nightContext } from '#hypnos/hypnos.service.ts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentRef } from '#workers/model.ts'
import { nativeHome } from '#store/native-home.ts'
import { loadTitan } from '#store/store.ts'
import { taskRuntimeDir } from '#store/paths.ts'
import { privateDir, replaceFile } from '#store/storage.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { projectsFor } from '#projects/read.ts'
import { matchesProject } from '#projects/identity.ts'
import { createDigestContext } from '#titan/digest-context.ts'
import { injectedDigest } from '#agents/transcript-content.ts'
import { changedMemoryText, memoryContextParts, memorySourceHashes, WORKER_MEMORY_CONTEXT_TOKENS, MEMORY_SOURCE, MEMORY_CONTEXT_INSTRUCTIONS, MEMORY_CHANGE_INSTRUCTIONS } from './context.ts'
import { polisFile, projectFile, readMemory } from './files.ts'
import { WORKERS_FILE } from './names.ts'
import { taskPolis } from '#poleis/poleis.service.ts'

const CHECKPOINT_LIMIT = 20
const CONTEXT_ID = /<othrys-memory\b[^>]* id="([A-Za-z0-9_-]+)"/
type MemorySnapshot = Record<string, string>

const snapshotId = ({ snapshot }: { snapshot: MemorySnapshot }) => createHash('sha256')
  .update(JSON.stringify(snapshot))
  .digest('base64url')

function readCheckpoints({ path }: { path: string }): Map<string, MemorySnapshot> {
  try {
    const saved: unknown = JSON.parse(readFileSync(
      path,
      'utf8',
    ))

    if (!saved || typeof saved !== 'object' || !('v' in saved) || saved.v !== 1
      || !('snapshots' in saved) || !saved.snapshots || typeof saved.snapshots !== 'object') {
      return new Map()
    }

    const checkpoints = new Map<string, MemorySnapshot>()

    for (const [
      id,
      value,
    ] of Object.entries(saved.snapshots)) {
      if (!value || typeof value !== 'object' || Array.isArray(value)
        || !Object.values(value).every(text => typeof text === 'string')) {
        continue
      }

      const snapshot = value as MemorySnapshot

      if (snapshotId({ snapshot }) === id) {
        checkpoints.set(
          id,
          snapshot,
        )
      }
    }

    return checkpoints
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return new Map()
    }

    throw error
  }
}

export function workerMemoryContext({
  titanId,
  task,
  previousDigest,
  folder,
}: {
  titanId: string
  task: string
  previousDigest?: string
  folder?: string
}): string {
  const owner = nativeHome().files.locateTask({ task })?.titan ?? titanId
  const state = loadTitan({ titanId: owner }).state
  const card = state.cards[task]

  if (!card) {
    return ''
  }

  const project = projectsFor({ state }).find(project =>
    !project.detached && matchesProject({
      project,
      ref: card.project,
    }))
  const { polis } = taskPolis({
    titanId: owner,
    state,
    card,
    folder: folder ?? card.agent?.cwd,
  })
  const files = [
    ...project ? [projectFile({ project })] : [],
    ...polis === 'shared' ? [] : [polisFile({ polis })],
    WORKERS_FILE,
  ]
  const memory = files.map(file => ({
    file,
    text: readMemory({ file }),
  }))
  const night = nightContext({ polis })

  const parts = memoryContextParts({
    memory,
    tokens: WORKER_MEMORY_CONTEXT_TOKENS,
  })
  parts.set(
    'hypnos',
    night,
  )
  const sources = memorySourceHashes({ memory })
  const snapshot = Object.fromEntries([
    ...parts,
    ...sources,
  ])
  const id = snapshotId({ snapshot })
  const checkpointFolder = taskRuntimeDir({ task })
  const path = join(
    checkpointFolder,
    'memory-checkpoints.json',
  )
  const started = performance.now()
  let checkpoints = new Map<string, MemorySnapshot>()

  try {
    checkpoints = readCheckpoints({ path })
  } catch (error) {
    log({
      level: 'warn',
      operation: 'memory.checkpoint',
      name: 'read',
      titanId: owner,
      taskId: task,
      error,
      ms: performance.now() - started,
    })
  }

  const previousId = previousDigest?.match(CONTEXT_ID)?.[1]
  const previous = previousId ? checkpoints.get(previousId) : undefined
  const changed: string[] = []

  for (const {
    file,
    text: saved,
  } of memory) {
    const key = `memory:${file}`
    const text = parts.get(key)!
    const source = `${MEMORY_SOURCE}${file}`
    const changedSource = previous?.[source] !== undefined && previous[source] !== snapshot[source]

    if (text !== previous?.[key] || changedSource) {
      const change = changedMemoryText({
        file,
        text,
        saved,
        before: previous?.[key],
        changedSource,
      })

      if (change) {
        changed.push(change)
      }
    }
  }

  for (const key of Object.keys(previous ?? {})) {
    if (key.startsWith('memory:') && !parts.has(key)) {
      changed.push(`${key.slice('memory:'.length)} is no longer in your memory context.`)
    }
  }

  if (!checkpoints.has(id)) {
    checkpoints.set(
      id,
      snapshot,
    )

    for (const older of [...checkpoints.keys()].slice(
      0,
      -CHECKPOINT_LIMIT,
    )) {
      checkpoints.delete(older)
    }

    const started = performance.now()

    try {
      privateDir({ dir: checkpointFolder })
      replaceFile({
        path,
        text: JSON.stringify({
          v: 1,
          snapshots: Object.fromEntries(checkpoints),
        }),
      })
    } catch (error) {
      log({
        level: 'warn',
        operation: 'memory.checkpoint',
        name: 'write',
        titanId: owner,
        taskId: task,
        error,
        ms: performance.now() - started,
      })
    }
  }

  return [
    `<othrys-memory task="${task}" id="${id}"${previous ? '' : ' full="true"'}>`,
    ...changed.length ? [
      previous ? MEMORY_CHANGE_INSTRUCTIONS : MEMORY_CONTEXT_INSTRUCTIONS,
      ...changed,
    ] : [],
    '</othrys-memory>',
    ...night !== (previous?.hypnos ?? '') ? [night || '<othrys-hypnos>Hypnos has ended. Ordinary instructions apply again.</othrys-hypnos>'] : [],
  ].join('\n\n')
}

export const createWorkerMemoryContext = ({
  titanId,
  task,
  agent,
  prompt,
  folder,
}: {
  titanId: string
  task: string
  agent?: AgentRef
  prompt?: string
  folder?: string
}) => createDigestContext({
  agent: () => {
    const owner = nativeHome().files.locateTask({ task })?.titan ?? titanId

    return agent ?? loadTitan({ titanId: owner }).state.cards[task]?.agent
  },
  initialDigest: prompt ? injectedDigest({ text: prompt }) : undefined,
  render: async ({ previousDigest }) => workerMemoryContext({
    titanId,
    task,
    previousDigest,
    folder: folder ?? agent?.cwd,
  }),
})
