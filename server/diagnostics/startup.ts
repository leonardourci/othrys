import { AsyncLocalStorage } from 'node:async_hooks'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { logAt, type LogLine } from '#core/diagnostics.ts'
import { oneDecimal } from '#core/log-line.ts'
import { othrysHome, replaceFile } from '#store/storage.ts'

const BOOT_PROBE_TIMEOUT_MS = 1000
const SLOWEST_PHASES = 10
interface Phase {
  name: string
  file?: string
  ms: number
  bytes?: number
  count?: number
  status?: string
  titanId?: string
  taskId?: string
  sessionId?: string
}
type Recorder = ({ phase }: { phase: Phase }) => void
type FinishPhase = ({
  bytes,
  count,
  status,
}
?: Pick<Phase, 'bytes' | 'count' | 'status'>) => void
const ignorePhase: FinishPhase = () => {}
const context = new AsyncLocalStorage<{
  record: Recorder
  active: boolean
}>()

function measuredPhase({
  record,
  name,
  ...scope
}: Omit<Phase, 'ms'> & { record: Recorder }): FinishPhase {
  const started = performance.now()

  return ({
    bytes,
    count,
    status,
  }: Pick<Phase, 'bytes' | 'count' | 'status'> = {}) => {
    record({
      phase: {
        ...scope,
        name,
        bytes,
        count,
        status,
        ms: performance.now() - started,
      },
    })
  }
}

export function startupPhase({
  name,
  ...scope
}: Omit<Phase, 'ms'>) {
  const current = context.getStore()

  if (!current?.active) {
    return ignorePhase
  }

  return measuredPhase({
    name,
    ...scope,
    record: current.record,
  })
}

export function startupFile({
  name,
  path,
}: {
  name: string
  path: string
}) {
  const current = context.getStore()

  if (!current?.active) {
    return ignorePhase
  }

  return measuredPhase({
    name,
    record: current.record,
    file: relative(
      othrysHome(),
      path,
    ),
  })
}

function bootIdentity(): {
  bootId: string
  firstAfterBoot: boolean
} {
  const bootTime = execFileSync(
    '/usr/sbin/sysctl',
    [
      '-n',
      'kern.boottime',
    ],
    {
      encoding: 'utf8',
      timeout: BOOT_PROBE_TIMEOUT_MS,
    },
  ).trim()
  const bootId = /\bsec\s*=\s*(\d+)/.exec(bootTime)?.[1]

  if (!bootId) {
    throw new Error('kern.boottime did not include boot seconds')
  }

  const path = join(
    othrysHome(),
    'startup-boot.json',
  )
  let previous: { bootId?: string } | undefined

  try {
    previous = JSON.parse(readFileSync(
      path,
      'utf8',
    ))
  } catch (error) {
    if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error
    }
  }

  const firstAfterBoot = previous?.bootId !== bootId

  if (firstAfterBoot) {
    replaceFile({
      path,
      text: JSON.stringify({ bootId }),
    })
  }

  return {
    bootId,
    firstAfterBoot,
  }
}

export function startStartup() {
  const correlationId = randomUUID()
  const pending: {
    line: LogLine
    at: string
  }[] = []
  const phases: Phase[] = []
  const milestones = new Set<string>()
  let published = false
  let finished = false

  const emit = ({ line }: { line: LogLine }) => {
    const at = new Date().toISOString()

    if (published) {
      logAt({
        line,
        at,
      })
    } else {
      pending.push({
        line,
        at,
      })
    }
  }

  const record = ({ phase }: { phase: Phase }) => {
    if (!finished) {
      phases.push(phase)
      phases.sort((
        first,
        second,
      ) => second.ms - first.ms)

      if (phases.length > SLOWEST_PHASES) {
        phases.pop()
      }
    }

    emit({
      line: {
        operation: 'startup.phase',
        correlationId,
        ...phase,
      },
    })
  }

  record({
    phase: {
      name: 'process.bootstrap',
      ms: performance.now(),
    },
  })
  let boot: ReturnType<typeof bootIdentity> | undefined

  if (process.platform === 'darwin') {
    const bootMeasured = measuredPhase({
      name: 'boot.identity',
      record,
    })

    try {
      boot = bootIdentity()
    } catch (error) {
      emit({
        line: {
          level: 'warn',
          operation: 'startup.boot',
          correlationId,
          error,
        },
      })
    } finally {
      bootMeasured()
    }
  }

  return {
    async during<Value>({ run }: { run(): Promise<Value> }): Promise<Value> {
      const scope = {
        record,
        active: true,
      }

      return context.run(
        scope,
        async () => {
          try {
            return await run()
          } finally {
            scope.active = false
          }
        },
      )
    },
    phase({
      name,
      ...scope
    }: Omit<Phase, 'ms'>) {
      return measuredPhase({
        name,
        ...scope,
        record,
      })
    },
    publish() {
      published = true

      for (const entry of pending.splice(0)) {
        logAt(entry)
      }
    },
    milestone({ name }: { name: string }) {
      if (milestones.has(name)) {
        return
      }

      milestones.add(name)
      emit({
        line: {
          operation: 'startup.milestone',
          correlationId,
          name,
          ms: performance.now(),
        },
      })
    },
    finish({
      status,
      error,
    }: {
      status: 'ready' | 'failed' | 'cancelled'
      error?: unknown
    }) {
      if (finished) {
        return
      }

      finished = true
      const summary = {
        operation: 'startup.summary',
        correlationId,
        status,
        ...boot,
        ms: performance.now(),
        slowest: phases.map(phase => ({
          ...phase,
          ms: oneDecimal({ value: phase.ms }),
        })),
      } satisfies LogLine
      phases.length = 0

      if (status !== 'failed') {
        emit({ line: summary })

        return
      }

      if (!published) {
        for (const entry of pending.splice(0)) {
          logAt(entry)
        }

        published = true
      }

      emit({
        line: {
          ...summary,
          level: 'error',
          error,
        },
      })
    },
  }
}
