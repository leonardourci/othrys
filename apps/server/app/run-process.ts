import { execFile, type ExecFileOptions } from 'node:child_process'
import { basename, extname, isAbsolute, resolve } from 'node:path'
import { promisify } from 'node:util'
import { log } from '#diagnostics/diagnostics.ts'

const execFileAsync = promisify(execFile)
// Tools whose first word is a subcommand; any other tool's first word may be a value, such as a task id.
const SUBCOMMAND_TOOLS = new Set([
  'git',
  'gh',
  'launchctl',
  'systemctl',
  'pnpm',
  'herdr',
])
// Flags whose next argument is a value, so `git -C <folder> fetch` is named after fetch.
const VALUE_FLAGS = new Set([
  '-C',
  '-c',
])
const SUBCOMMAND = /^[a-z][a-z-]*$/

// The tool, and its subcommand when it has one, for the log line; never a path or value.
// ponytail: only -C and -c are known to take a value; another flag's value can still read as the subcommand.
function runName({
  command,
  args,
}: {
  command: string
  args: string[]
}): string {
  const tool = basename(command)

  if (!SUBCOMMAND_TOOLS.has(tool)) {
    return tool
  }

  let takesValue = false

  for (const arg of args) {
    if (takesValue || arg.startsWith('-')) {
      takesValue = VALUE_FLAGS.has(arg)

      continue
    }

    return SUBCOMMAND.test(arg) ? `${tool} ${arg}` : tool
  }

  return tool
}

// What a finished child printed and how it ended: status is null when a signal or the timeout stopped it.
export type ProcessResult = {
  status: number | null
  stdout: string
  stderr: string
  error?: NodeJS.ErrnoException
}

type ProcessInput = {
  command: string
  args: string[]
  cwd?: string
  env?: NodeJS.ProcessEnv
  input?: string | Buffer
  timeout?: number
  cacheMs?: number
}

export async function runProcess({
  command,
  args,
  cwd,
  env,
  input,
  timeout,
  cacheMs,
}: ProcessInput): Promise<ProcessResult> {
  try {
    const output = await runFile({
      command,
      args,
      input,
      cacheMs,
      options: {
        cwd,
        env,
        timeout,
        maxBuffer: PROCESS_BUFFER,
      },
    })

    return {
      status: 0,
      ...output,
    }
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & {
      stdout?: string
      stderr?: string
    }

    const result: ProcessResult = {
      status: typeof failure.code === 'number' ? failure.code : null,
      stdout: failure.stdout ?? '',
      stderr: failure.stderr ?? '',
    }

    if (typeof failure.code === 'string') {
      result.error = failure
    }

    return result
  }
}

const PROCESS_LIMIT = 4
const PROCESS_TIMEOUT_MS = 30_000
const PROCESS_BUFFER = 64 * 1024 * 1024
const CACHE_LIMIT = 256
let active = 0
const queue: (() => void)[] = []
type Output = {
  stdout: string
  stderr: string
}
const pendingReads = new Map<string, Promise<Output>>()
const reads = new Map<string, {
  output: Output
  expires: number
}>()

async function limited<T>({ run }: { run(): Promise<T> }): Promise<T> {
  if (active >= PROCESS_LIMIT) {
    await new Promise<void>(resolve => queue.push(resolve))
  } else {
    active++
  }

  try {
    return await run()
  } finally {
    const next = queue.shift()

    if (next) {
      next()
    } else {
      active--
    }
  }
}

async function executeFile({
  command,
  args,
  options,
  input,
}: {
  command: string
  args: string[]
  options: ExecFileOptions
  input?: string | Buffer
}): Promise<Output> {
  const started = performance.now()
  let exitCode = 0
  let code: string | undefined

  try {
    const nodeScript = isAbsolute(command) && [
      '.js',
      '.mjs',
      '.cjs',
    ].includes(extname(command))
    const pending = execFileAsync(
      nodeScript ? process.execPath : command,
      nodeScript ? [
        command,
        ...args,
      ] : args,
      {
        ...options,
        encoding: 'utf8',
      },
    )
    pending.child?.stdin?.on(
      'error',
      () => {},
    )
    pending.child?.stdin?.end(input)
    const output = await pending

    // KEEP: a program that is stopped by the time limit can still end with status 0, its output cut short.
    if (pending.child?.killed) {
      throw Object.assign(
        new Error(`${basename(command)} was stopped by its time limit`),
        {
          ...output,
          killed: true,
        },
      )
    }

    return output
  } catch (error) {
    const reason = error instanceof Error && 'code' in error ? error.code : undefined
    exitCode = typeof reason === 'number' ? reason : 1
    code = typeof reason === 'string' ? reason : undefined

    throw error
  } finally {
    log({
      operation: 'exec',
      detailed: exitCode === 0 && quietGit({
        command,
        args,
      }),
      name: runName({
        command,
        args,
      }),
      exitCode,
      code,
      ms: performance.now() - started,
    })
  }
}

function quietGit({
  command,
  args,
}: {
  command: string
  args: string[]
}): boolean {
  return basename(command) === 'git' && [
    'rev-parse',
    'symbolic-ref',
    'remote',
  ].includes(args[0] ?? '')
}

export function runFile({
  command,
  args,
  options,
  input,
  cacheMs,
}: {
  command: string
  args: string[]
  options: ExecFileOptions
  input?: string | Buffer
  cacheMs?: number
}): Promise<Output> {
  const managed = [
    'git',
    'gh',
    'ps',
  ].includes(basename(command)) || Boolean(process.env.OTHRYS_GH
    && resolve(command) === resolve(process.env.OTHRYS_GH))
  const environment = { ...options.env ?? process.env }
  const cwd = typeof options.cwd === 'string' ? resolve(options.cwd) : options.cwd ?? process.cwd()
  const executionOptions = {
    ...options,
    cwd,
    env: environment,
    timeout: managed ? options.timeout ?? PROCESS_TIMEOUT_MS : options.timeout,
    killSignal: managed ? options.killSignal ?? 'SIGKILL' : options.killSignal,
  }
  const key = cacheMs === undefined || options.signal ? undefined : JSON.stringify([
    command,
    managed,
    args,
    executionOptions,
    input,
    cacheMs,
  ])

  if (key !== undefined) {
    const known = reads.get(key)

    if (known && known.expires > performance.now()) {
      reads.delete(key)
      reads.set(
        key,
        known,
      )

      return Promise.resolve(known.output)
    }

    const pending = pendingReads.get(key)

    if (pending) {
      return pending
    }
  }

  const run = () => executeFile({
    command,
    args,
    options: executionOptions,
    input,
  })
  const promise = managed ? limited({ run }) : run()

  if (key !== undefined && cacheMs !== undefined) {
    pendingReads.set(
      key,
      promise,
    )
    void promise.then(
      output => {
        pendingReads.delete(key)

        if (cacheMs > 0) {
          reads.set(
            key,
            {
              output,
              expires: performance.now() + cacheMs,
            },
          )

          if (reads.size > CACHE_LIMIT) {
            const oldest = reads.keys().next()

            if (!oldest.done) {
              reads.delete(oldest.value)
            }
          }
        }
      },
      () => {
        pendingReads.delete(key)
      },
    )
  }

  return promise
}
