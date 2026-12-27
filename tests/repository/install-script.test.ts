// Runs for: install.sh, apps/server/setup
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, test } from 'vitest'
import { git } from '../setup/upgrade.ts'

const SCRIPT = readFileSync(
  join(
    import.meta.dirname,
    '../../install.sh',
  ),
  'utf8',
)
const REPOSITORY = 'https://github.com/leonardourci/othrys.git'
const OLDER = 'v1.2.2'
const NEWER = 'v1.2.3'
// Every program the script needs, as stand-ins that write down how they were called; git is the real one.
const NODE = 'if [ "$2" = --version ]; then echo "$INSTALLED"; fi'
const SERVER = 'mkdir -p "$HOME/server/dist/cli" && echo "server of ${4##*/}" > "$HOME/server/dist/cli/othrys.js" && tar -czf "$3" -C "$HOME/server" dist'
const PROGRAMS = {
  node: NODE,
  npx: '',
  curl: SERVER,
}

const scratch = mkdtempSync(join(
  tmpdir(),
  'install-',
))
const origin = join(
  scratch,
  'origin',
)

beforeAll(() => {
  mkdirSync(origin)
  git({
    cwd: origin,
    args: [
      'init',
      '-q',
      '-b',
      'main',
    ],
  })

  for (const release of [
    OLDER,
    NEWER,
    'main',
  ]) {
    writeFileSync(
      join(
        origin,
        'source.txt',
      ),
      release,
    )
    git({
      cwd: origin,
      args: [
        'add',
        '.',
      ],
    })
    git({
      cwd: origin,
      args: [
        'commit',
        '-q',
        '-m',
        release,
      ],
    })

    if (release !== 'main') {
      git({
        cwd: origin,
        args: [
          'tag',
          release,
        ],
      })
    }
  }
})

const computer = ({
  programs = PROGRAMS,
}: {
  programs?: Partial<Record<keyof typeof PROGRAMS, string>>
} = {}) => {
  const home = mkdtempSync(join(
    scratch,
    'home-',
  ))
  const bin = join(
    home,
    'bin',
  )
  const calls = join(
    home,
    'calls',
  )
  mkdirSync(bin)
  writeFileSync(
    join(
      home,
      '.gitconfig',
    ),
    `[url "${origin}"]\n  insteadOf = ${REPOSITORY}\n`,
  )

  for (const [
    name,
    body,
  ] of Object.entries(programs)) {
    writeFileSync(
      join(
        bin,
        name,
      ),
      `#!/bin/sh\necho "${name} $*" >> "${calls}"\n${body}\n`,
      { mode: 0o755 },
    )
  }

  const folder = join(
    home,
    '.local/share/othrys/source',
  )

  const inFolder = ({ file }: { file: string }) => {
    const path = join(
      folder,
      file,
    )

    return existsSync(path) ? readFileSync(
      path,
      'utf8',
    ).trim() : undefined
  }

  return {
    folder,
    inFolder,
    // Pipes the script into sh, as the line in the README does.
    paste: ({
      release = '',
      script = SCRIPT,
      cwd = home,
      installed = '',
    }: {
      release?: string
      script?: string
      cwd?: string
      installed?: string
    } = {}) => spawnSync(
      '/bin/sh',
      [],
      {
        cwd,
        input: script.replace(
          '\nRELEASE=\n',
          `\nRELEASE=${release}\n`,
        ),
        env: {
          HOME: home,
          INSTALLED: installed,
          GIT_CONFIG_NOSYSTEM: '1',
          PATH: `${bin}:/usr/bin:/bin`,
        },
        encoding: 'utf8',
      },
    ),
    calls: () => existsSync(calls) ? readFileSync(
      calls,
      'utf8',
    ) : '',
  }
}

test(
  'an old Node stops the installation with one sentence before anything is fetched',
  () => {
    const {
      paste,
      calls,
      folder,
    } = computer({
      programs: {
        ...PROGRAMS,
        node: 'exit 1',
      },
    })
    const result = paste({ release: NEWER })

    expect(result.status).toBe(1)
    expect(result.stderr).toBe('Othrys needs Node 22.13 or newer. Install it from https://nodejs.org, then run this again.\n')
    expect(calls()).not.toMatch(/^(npx|curl) /m)
    expect(existsSync(folder)).toBe(false)
  },
)

test(
  'a download of the script that is cut off anywhere runs nothing',
  () => {
    const {
      paste,
      calls,
      folder,
    } = computer()
    const lines = SCRIPT.trimEnd().split('\n')

    for (let kept = 1; kept < lines.length; kept++) {
      paste({
        release: NEWER,
        script: lines.slice(
          0,
          kept,
        ).join('\n'),
      })
    }

    expect(calls()).toBe('')
    expect(existsSync(folder)).toBe(false)
  },
)

test(
  'the line of a release gets that release and its built server, and builds nothing',
  () => {
    const {
      paste,
      calls,
      inFolder,
    } = computer()

    expect(paste({ release: NEWER }).status).toBe(0)
    expect(inFolder({ file: 'source.txt' })).toBe(NEWER)
    expect(inFolder({ file: 'dist/cli/othrys.js' })).toBe(`server of othrys-server-${NEWER}.tar.gz`)
    expect(calls()).not.toContain('run build')
    expect(calls()).toMatch(/^node dist\/cli\/othrys\.js setup$/m)
  },
)

test(
  'a finished installation stays as it is, says its version and where it updates, and is started',
  () => {
    const {
      paste,
      calls,
      inFolder,
    } = computer()
    paste({ release: OLDER })
    const again = paste({
      release: NEWER,
      installed: OLDER,
    })

    expect(again.status).toBe(0)
    expect(again.stdout).toContain(`Othrys ${OLDER} is already installed`)
    expect(again.stdout).toContain('press Upgrade in Settings, About')
    expect(inFolder({ file: 'source.txt' })).toBe(OLDER)
    expect(calls().match(/^curl /gm)).toHaveLength(1)
    expect(calls().match(/^node dist\/cli\/othrys\.js setup$/gm)).toHaveLength(2)
  },
)

test(
  'an installation of an older release that stopped halfway is finished with the source and the server of the newer one',
  () => {
    const {
      paste,
      folder,
      inFolder,
    } = computer()
    paste({ release: OLDER })
    rmSync(
      join(
        folder,
        'dist',
      ),
      { recursive: true },
    )

    expect(paste({ release: NEWER }).status).toBe(0)
    expect(inFolder({ file: 'source.txt' })).toBe(NEWER)
    expect(inFolder({ file: 'dist/cli/othrys.js' })).toBe(`server of othrys-server-${NEWER}.tar.gz`)
  },
)

test(
  'a source that somebody changed is left alone with one sentence',
  () => {
    const {
      paste,
      folder,
      inFolder,
    } = computer()
    paste({ release: OLDER })
    rmSync(
      join(
        folder,
        'dist',
      ),
      { recursive: true },
    )
    writeFileSync(
      join(
        folder,
        'source.txt',
      ),
      'mine',
    )
    const result = paste({ release: NEWER })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('was changed, so it stays as it is')
    expect(inFolder({ file: 'source.txt' })).toBe('mine')
    expect(inFolder({ file: 'dist/cli/othrys.js' })).toBeUndefined()
  },
)

test(
  'the line of a release pasted inside a clone of Othrys leaves that clone alone',
  () => {
    const {
      paste,
      inFolder,
    } = computer()
    const clone = mkdtempSync(join(
      scratch,
      'clone-',
    ))
    mkdirSync(
      join(
        clone,
        'apps/server/cli',
      ),
      { recursive: true },
    )

    for (const file of [
      'install.sh',
      'apps/server/cli/othrys.ts',
    ]) {
      writeFileSync(
        join(
          clone,
          file,
        ),
        '',
      )
    }

    expect(paste({
      release: NEWER,
      cwd: clone,
    }).status).toBe(0)
    expect(existsSync(join(
      clone,
      'dist',
    ))).toBe(false)
    expect(inFolder({ file: 'source.txt' })).toBe(NEWER)
  },
)

test(
  'without a release the script builds what is on main',
  () => {
    const {
      paste,
      calls,
      inFolder,
    } = computer()

    expect(paste().status).toBe(0)
    expect(inFolder({ file: 'source.txt' })).toBe('main')
    expect(calls()).toMatch(/^npx .* run build$/m)
    expect(calls()).not.toMatch(/^curl /m)
  },
)

test(
  'packages that cannot be fetched stop the installation with one sentence, and nothing is started',
  () => {
    const {
      paste,
      calls,
    } = computer({
      programs: {
        ...PROGRAMS,
        npx: 'exit 1',
      },
    })
    const result = paste({ release: NEWER })

    expect(result.status).toBe(1)
    expect(result.stderr).toBe('The packages of Othrys could not be installed. Check your connection, then run this again.\n')
    expect(calls()).not.toContain('setup')
  },
)
