import { readlinkSync } from 'node:fs'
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

// Every running process's command line and working folder, to tell whether a folder is in use before deleting it.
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
