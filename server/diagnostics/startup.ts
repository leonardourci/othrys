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
const context = new AsyncLocalStorage<{
  record: Recorder
  active: boolean
}>()

function measuredPhase({
  record,
  name,
  ...scope
}: Omit<Phase, 'ms'> & { record?: Recorder }) {
  const started = performance.now()

  return ({
    bytes,
    count,
    status,
  }: Pick<Phase, 'bytes' | 'count' | 'status'> = {}) => {
    record?.({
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

  return measuredPhase({
    name,
    ...scope,
    record: current?.active ? current.record : undefined,
  })
}

export function startupFile({
  name,
  path,
}: {
  name: string
  path: string
}) {
  return startupPhase({
    name,
    file: relative(
      othrysHome(),
      path,
    ),
  })
}

function bootIdentity(): {
  bootId?: string
  firstAfterBoot?: boolean
} {
  if (process.platform !== 'darwin') {
    return {}
  }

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

  replaceFile({
    path,
    text: JSON.stringify({ bootId }),
  })

  return {
    bootId,
    firstAfterBoot: previous?.bootId !== bootId,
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
    phases.push(phase)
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
  let boot: ReturnType<typeof bootIdentity> = {}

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
    finish({ status }: { status: 'ready' | 'failed' }) {
      const summary = {
        operation: 'startup.summary',
        correlationId,
        status,
        ...boot,
        ms: performance.now(),
        slowest: [...phases].sort((
          a,
          b,
        ) => b.ms - a.ms).slice(
          0,
          SLOWEST_PHASES,
        )
          .map(phase => ({
            ...phase,
            ms: oneDecimal({ value: phase.ms }),
          })),
      } satisfies LogLine
      phases.length = 0

      if (!published && status === 'failed') {
        logAt({
          line: {
            ...summary,
            level: 'error',
            error: 'Startup failed before diagnostics opened',
          },
        })

        return
      }

      emit({ line: summary })
    },
  }
}
