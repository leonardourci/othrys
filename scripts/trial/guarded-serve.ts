import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const GUARD_FOLDER = 'guard-bin'
const FORMAT_FILE = 'home-format.json'

export const formatOf = ({ folder }: { folder: string }) => join(
  folder,
  FORMAT_FILE,
)

const guardBinOf = ({ copy }: { copy: string }) => join(
  copy,
  GUARD_FOLDER,
)

export const keptFormat = ({ copy }: { copy: string }) => formatOf({ folder: guardBinOf({ copy }) })

// No build serves a home of a newer format, so a locked copy starts only through `serveGuardedCopy`.
export function lock({ copy }: { copy: string }): void {
  writeFileSync(
    formatOf({ folder: copy }),
    `${JSON.stringify({
      version: Number.MAX_SAFE_INTEGER,
      trial: 'Serve this copy only with pnpm trial-guarded-copy --serve.',
    })}\n`,
  )
}

export function lockGuardedCopy({ copy }: { copy: string }): void {
  copyFileSync(
    formatOf({ folder: copy }),
    keptFormat({ copy }),
  )
  lock({ copy })
}

// The copied state names task folders and running processes of the real home, which a server may delete or stop.
export function macBox({
  copy,
  runners = false,
}: {
  copy: string
  runners?: boolean
}): string[] {
  if (process.platform !== 'darwin') {
    throw new Error('a guarded copy can only be served on a Mac: its box is macOS\'s sandbox-exec')
  }

  const inCopy = `(subpath ${JSON.stringify(copy)})`

  return [
    '/usr/bin/sandbox-exec',
    '-p',
    [
      '(version 1)',
      '(allow default)',
      '(deny file-write*)',
      `(allow file-write* ${inCopy} (literal "/dev/null") (literal "/dev/tty"))`,
      '(deny network-outbound)',
      `(allow network-outbound (remote unix-socket ${inCopy}))`,
      '(deny signal)',
      ...runners ? ['(allow signal (target same-sandbox))'] : [
        '(allow signal (target self))',
        '(allow signal (target children))',
      ],
      // macOS runs no setuid program in a sandbox, and Othrys asks ps about its own processes.
      '(allow process-exec (literal "/bin/ps") (with no-sandbox))',
      // Othrys types replies into Terminal and iTerm windows through osascript.
      '(deny appleevent-send)',
      '(deny process-exec (literal "/usr/bin/osascript"))',
    ].join('\n'),
  ]
}

export async function serveGuardedCopy({
  copy: folder,
  build,
  box = macBox,
}: {
  copy: string
  build: string
  box?({ copy }: { copy: string }): string[]
}): Promise<number> {
  const copy = realpathSync(folder)

  if (!existsSync(keptFormat({ copy }))) {
    throw new Error(`${copy} is not a copy made by trial-guarded-copy`)
  }

  const [
    command = process.execPath,
    ...args
  ] = [
    ...box({ copy }),
    process.execPath,
    join(
      realpathSync(build),
      'cli',
      'othrys.js',
    ),
    'serve',
    '--port',
    '0',
  ]
  const temp = join(
    copy,
    'tmp',
  )
  mkdirSync(
    temp,
    { recursive: true },
  )
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([name]) => !name.startsWith('OTHRYS_')))
  copyFileSync(
    keptFormat({ copy }),
    formatOf({ folder: copy }),
  )

  try {
    return await new Promise((
      resolve,
      reject,
    ) => {
      const server = spawn(
        command,
        args,
        {
          stdio: 'inherit',
          env: {
            ...env,
            OTHRYS_HOME: copy,
            TMPDIR: temp,
            PATH: `${guardBinOf({ copy })}:${process.env.PATH}`,
          },
        },
      )
      const stop = () => server.kill('SIGTERM')
      process.once(
        'SIGINT',
        stop,
      )
      process.once(
        'SIGTERM',
        stop,
      )

      const forgetSignals = () => {
        process.off(
          'SIGINT',
          stop,
        )
        process.off(
          'SIGTERM',
          stop,
        )
      }

      server.once(
        'error',
        error => {
          forgetSignals()
          reject(error)
        },
      )
      server.once(
        'exit',
        code => {
          forgetSignals()
          resolve(code ?? 1)
        },
      )
    })
  } finally {
    lock({ copy })
  }
}
