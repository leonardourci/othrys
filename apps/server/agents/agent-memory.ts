import type { ChildProcess } from 'node:child_process'
import { runFile } from '#app/run-process.ts'
import { log, logMode } from '#diagnostics/diagnostics.ts'
import { logged } from '#diagnostics/log-line.ts'

const KB = 1024
// A listing that takes longer is stopped, so a stuck ps never piles up one more process each sample.
const LISTING_TIMEOUT_MS = 10_000
const MEMORY_CACHE_MS = 1000
// Every process's id, parent and resident memory in kilobytes, without a header, on macOS and Linux alike.
const LISTING = [
  '-A',
  '-o',
  'pid=,ppid=,rss=',
]

interface AgentIds {
  titanId: string
  taskId?: string
  sessionId?: string
}

// The agent processes the server runs, with the ids their memory is listed under; a session's id is set once it opens.
const agents = new Map<number, AgentIds>()

export function moveAgentMemory({
  task,
  from,
  to,
}: {
  task: string
  from: string
  to: string
}): void {
  for (const ids of agents.values()) {
    if (ids.taskId === task && ids.titanId === from) {
      ids.titanId = to
    }
  }
}

export function watchAgent({
  child,
  ids,
}: {
  child: ChildProcess
  ids: AgentIds
}): void {
  const pid = child.pid

  if (pid === undefined) {
    return
  }

  agents.set(
    pid,
    ids,
  )
  child.once(
    'exit',
    () => agents.delete(pid),
  )
}

export const agentPid = ({
  titan,
  task,
}: {
  titan: string
  task: string
}): number | undefined => [...agents].findLast(([
  ,
  ids,
]) => ids.titanId === titan && ids.taskId === task)?.[0]

// The resident memory of each root's whole process tree in one `ps` listing: the root and everything it started.
function treeMemory({
  listing,
  roots,
}: {
  listing: string
  roots: number[]
}): Map<number, number> {
  const rss = new Map<number, number>()
  const children = new Map<number, number[]>()

  for (const row of listing.split('\n')) {
    // A row without three numbers, such as a blank last line, reads as NaN and is skipped.
    const [
      pid = Number.NaN,
      parent = Number.NaN,
      kb = Number.NaN,
    ] = row.trim().split(/\s+/)
      .map(Number)

    if (!Number.isInteger(pid) || !Number.isInteger(parent) || !Number.isFinite(kb)) {
      continue
    }

    rss.set(
      pid,
      kb * KB,
    )
    const siblings = children.get(parent) ?? []
    siblings.push(pid)
    children.set(
      parent,
      siblings,
    )
  }

  const trees = new Map<number, number>()

  for (const root of roots.filter(pid => rss.has(pid))) {
    let total = 0
    const left = [root]

    for (let pid = left.pop(); pid !== undefined; pid = left.pop()) {
      total += rss.get(pid) ?? 0
      left.push(...children.get(pid) ?? [])
    }

    trees.set(
      root,
      total,
    )
  }

  return trees
}

// One line listing every agent the server runs with its process tree's resident memory, from one process listing.
// Given a session, a detailed reading of that agent alone, such as at the start and end of its turn.
export async function logAgentMemory({
  sessionId,
  name,
  signal,
}: {
  sessionId?: string
  name?: string
  signal?: AbortSignal
} = {}): Promise<void> {
  const detailed = sessionId !== undefined
  const watched = [...agents].filter(([
    ,
    ids,
  ]) => !detailed || ids.sessionId === sessionId)

  if (!watched.length || !logged({
    mode: logMode(),
    line: { detailed },
  })) {
    return
  }

  const started = performance.now()
  const { stdout } = await runFile({
    command: 'ps',
    args: LISTING,
    options: {
      encoding: 'utf8',
      timeout: LISTING_TIMEOUT_MS,
    },
    cacheMs: MEMORY_CACHE_MS,
  })

  if (signal?.aborted) {
    return
  }

  const roots = watched.map(([pid]) => pid)
  const trees = treeMemory({
    listing: stdout,
    roots,
  })
  log({
    operation: 'agent.memory',
    name,
    detailed,
    ms: performance.now() - started,
    agents: watched.flatMap(([
      pid,
      ids,
    ]) => {
      const rss = trees.get(pid)

      return rss === undefined ? [] : [
        {
          ...ids,
          rss,
        },
      ]
    }),
  })
}
