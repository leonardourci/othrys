import { readdirSync, readFileSync, readlinkSync } from 'node:fs'
import { runFile } from './run-process.ts'

// The process ended, or it belongs to another user, whose processes lsof leaves out as well.
const UNREADABLE = new Set([
  'ENOENT',
  'ESRCH',
  'EACCES',
  'EPERM',
])
const PROCESS_SCAN_OPTIONS = {
  encoding: 'utf8' as const,
  timeout: 5000,
  maxBuffer: 16 * 1024 * 1024,
}
const OPEN_FILES_LIMIT = 64 * 1024 * 1024

export async function processPaths(): Promise<string[]> {
  const { stdout: commands } = await runFile({
    command: '/bin/ps',
    args: [
      '-axww',
      '-o',
      'pid=',
      '-o',
      'command=',
    ],
    options: PROCESS_SCAN_OPTIONS,
  })
  const pids = commands.trimEnd().split('\n')
    .flatMap(line => /^\s*(\d+)\s/.exec(line)?.[1] ?? [])

  if (!pids.includes(String(process.pid))) {
    throw new Error('The process listing did not include Othrys.')
  }

  if (process.platform === 'darwin') {
    const { stdout: directories } = await runFile({
      command: '/usr/sbin/lsof',
      args: [
        '-nP',
        '-a',
        '-d',
        'cwd',
        '-Fpn',
      ],
      options: PROCESS_SCAN_OPTIONS,
    })
    const workingDirectories = directories.split('\n')

    if (!workingDirectories.includes(`p${process.pid}`)) {
      throw new Error('The working directory listing did not include Othrys.')
    }

    return [
      commands,
      ...workingDirectories.filter(line => line.startsWith('n')).map(line => line.slice(1)),
    ]
  }

  if (process.platform !== 'linux') {
    throw new Error('Process working directory inspection is unavailable on this platform.')
  }

  const directories = [readlinkSync('/proc/self/cwd')]

  for (const pid of pids) {
    try {
      directories.push(readlinkSync(`/proc/${pid}/cwd`))
    } catch (error) {
      if (!UNREADABLE.has((error as NodeJS.ErrnoException).code ?? '')) {
        throw error
      }
    }
  }

  return [
    commands,
    ...directories,
  ]
}

const otherProcesses = () => readdirSync('/proc').filter(name => /^\d+$/.test(name) && name !== String(process.pid))

// The server watches the logs of its tasks, so its own open files say nothing.
async function openFiles(): Promise<string> {
  if (process.platform === 'darwin') {
    const { stdout } = await runFile({
      command: '/usr/sbin/lsof',
      args: [
        '-nP',
        '-a',
        '-u',
        String(process.getuid!()),
        '-p',
        `^${process.pid}`,
        '-Fn',
      ],
      options: {
        ...PROCESS_SCAN_OPTIONS,
        maxBuffer: OPEN_FILES_LIMIT,
      },
    })

    return stdout
  }

  const paths: string[] = []

  for (const pid of otherProcesses()) {
    try {
      const folder = `/proc/${pid}/fd`

      for (const file of readdirSync(folder)) {
        paths.push(readlinkSync(`${folder}/${file}`))
      }
    } catch (error) {
      if (!UNREADABLE.has((error as NodeJS.ErrnoException).code ?? '')) {
        throw error
      }
    }
  }

  return paths.join('\n')
}

async function environments(): Promise<string> {
  if (process.platform === 'darwin') {
    const { stdout } = await runFile({
      command: '/bin/ps',
      args: [
        '-axEww',
        '-o',
        'command=',
      ],
      options: {
        ...PROCESS_SCAN_OPTIONS,
        maxBuffer: OPEN_FILES_LIMIT,
      },
    })

    return stdout
  }

  const found: string[] = []

  for (const pid of otherProcesses()) {
    try {
      found.push(readFileSync(
        `/proc/${pid}/environ`,
        'utf8',
      ))
    } catch (error) {
      if (!UNREADABLE.has((error as NodeJS.ErrnoException).code ?? '')) {
        throw error
      }
    }
  }

  return found.join('\n')
}

// `copy-1` is not in use because `copy-12` is.
function namesPath({
  text,
  path,
}: {
  text: string
  path: string
}): boolean {
  for (let at = text.indexOf(path); at >= 0; at = text.indexOf(
    path,
    at + 1,
  )) {
    if (!/[\w-]/.test(text.charAt(at + path.length))) {
      return true
    }
  }

  return false
}

export interface ProgramsInUse {
  uses({ path }: { path: string }): boolean
  names({ path }: { path: string }): boolean
}

// uses: a command line, working folder or open file. names: an environment variable, which can hold secrets, so its text stays in here.
export async function programsInUse(): Promise<ProgramsInUse> {
  const used = [
    ...await processPaths(),
    await openFiles(),
  ]
  const named = await environments()

  return {
    uses: ({ path }) => used.some(text => namesPath({
      text,
      path,
    })),
    names: ({ path }) => namesPath({
      text: named,
      path,
    }),
  }
}
