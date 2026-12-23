import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { git } from './setup/upgrade.ts'

const SCRIPT = join(
  import.meta.dirname,
  '..',
  'scripts',
  'changelog',
  'cli.ts',
)
const TEMPLATES = [
  'template.md',
  'release-template.md',
]
const CHILD_PROCESS_TIMEOUT_MS = 30_000
const NOTES = 'changelog/next'

const note = ({
  newItem = 'Nothing.',
  fixed = 'Nothing.',
  agents = 'Nothing.',
  internal = 'Nothing.',
}: {
  newItem?: string
  fixed?: string
  agents?: string
  internal?: string
}) => `## New

${newItem}

## Improved

Nothing.

## Fixed

${fixed}

## Upgrade notes

Nothing.

## For agents

${agents}

## Internal

${internal}
`

function repository() {
  const root = mkdtempSync(join(
    tmpdir(),
    'othrys-changelog-',
  ))
  mkdirSync(
    join(
      root,
      NOTES,
    ),
    { recursive: true },
  )

  for (const file of TEMPLATES) {
    copyFileSync(
      join(
        import.meta.dirname,
        '..',
        'changelog',
        file,
      ),
      join(
        root,
        'changelog',
        file,
      ),
    )
  }

  git({
    cwd: root,
    args: [
      'init',
      '--initial-branch=main',
    ],
  })
  git({
    cwd: root,
    args: [
      'add',
      '-A',
    ],
  })
  git({
    cwd: root,
    args: [
      'commit',
      '-m',
      'start',
    ],
  })
  git({
    cwd: root,
    args: [
      'tag',
      'v0.5.0',
    ],
  })

  return root
}

const changelog = ({
  root,
  args,
}: {
  root: string
  args: string[]
}) => spawnSync(
  process.execPath,
  [
    '--conditions=source',
    SCRIPT,
    ...args,
  ],
  {
    cwd: root,
    encoding: 'utf8',
    timeout: CHILD_PROCESS_TIMEOUT_MS,
  },
)

const write = ({
  root,
  file,
  text,
}: {
  root: string
  file: string
  text: string
}) => writeFileSync(
  join(
    root,
    NOTES,
    file,
  ),
  text,
)

const notes = ({ root }: { root: string }) => readdirSync(join(
  root,
  NOTES,
))

test(
  'a new note has every section, says Nothing. in each and passes the check',
  () => {
    const root = repository()
    const created = changelog({
      root,
      args: [
        'new',
        'faster-boards',
        '--pr',
        '901',
        '--date',
        '2026-12-20',
      ],
    })

    expect(
      created.status,
      created.stderr,
    ).toBe(0)
    expect(notes({ root })).toEqual(['2026-12-20-901-faster-boards.md'])
    expect(readFileSync(
      join(
        root,
        NOTES,
        '2026-12-20-901-faster-boards.md',
      ),
      'utf8',
    )).toBe(note({}))
    expect(changelog({
      root,
      args: ['check'],
    }).status).toBe(0)
  },
)

test(
  'new and check --fix refuse a malformed date',
  () => {
    const root = repository()
    const result = changelog({
      root,
      args: [
        'new',
        'boards',
        '--pr',
        '901',
        '--date',
        '../outside',
      ],
    })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('the name must be')
    expect(notes({ root })).toEqual([])

    const file = '2026-12-20-901-boards.md'
    write({
      root,
      file,
      text: note({}),
    })
    const fixed = changelog({
      root,
      args: [
        'check',
        '--fix',
        '--pr',
        '901',
        '--base',
        'main',
        '--date',
        '../outside',
      ],
    })

    expect(fixed.status).toBe(1)
    expect(fixed.stderr).toContain('the name must be')
    expect(notes({ root })).toEqual([file])
  },
)

test.each([
  {
    name: 'a missing section',
    file: '2026-12-20-901-x.md',
    text: note({}).replace(
      '## Upgrade notes\n\nNothing.\n\n',
      '',
    ),
    problem: 'the sections must be, in this order: New, Improved, Fixed, Upgrade notes, For agents, Internal',
  },
  {
    name: 'an empty section',
    file: '2026-12-20-901-x.md',
    text: note({ fixed: '' }),
    problem: 'Fixed is empty; write Nothing.',
  },
  {
    name: 'an item without a bold title',
    file: '2026-12-20-901-x.md',
    text: note({ newItem: '- Boards open faster.' }),
    problem: 'each item in New starts with a bold title',
  },
  {
    name: 'a title without its final period',
    file: '2026-12-20-901-x.md',
    text: note({ newItem: '- **Faster boards** Boards open faster.' }),
    problem: 'each item in New starts with a bold title',
  },
  {
    name: 'prose instead of items',
    file: '2026-12-20-901-x.md',
    text: note({ agents: 'Agents should know this.' }),
    problem: 'For agents must be Nothing. or a list of items',
  },
  {
    name: 'a date after today',
    file: '2999-01-01-901-x.md',
    text: note({}),
    problem: '2999-01-01 is after today',
  },
  {
    name: 'a date that does not exist',
    file: '2026-02-30-901-x.md',
    text: note({}),
    problem: '2026-02-30 is not a date',
  },
  {
    name: 'a name without the pull request number',
    file: 'faster-boards.md',
    text: note({}),
    problem: 'the name must be <YYYY-MM-DD>-<pull request number>-<lowercase-words>.md',
  },
])(
  'the check names $name',
  ({
    file,
    text,
    problem,
  }) => {
    const root = repository()
    write({
      root,
      file,
      text,
    })
    const result = changelog({
      root,
      args: ['check'],
    })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain(`${NOTES}/${file}: ${problem}`)
  },
)

test(
  'a pull request needs a note of its own, and may add notes for others',
  () => {
    const root = repository()
    write({
      root,
      file: '2026-12-20-900-other.md',
      text: note({}),
    })
    const missing = changelog({
      root,
      args: [
        'check',
        '--pr',
        '901',
        '--base',
        'main',
      ],
    })

    expect(missing.status).toBe(1)
    expect(missing.stderr).toContain('This pull request has no note')
    expect(missing.stderr).toContain('2026-12-20-900-other.md')

    write({
      root,
      file: '2026-12-20-901-mine.md',
      text: note({}),
    })
    git({
      cwd: root,
      args: [
        'add',
        '-A',
      ],
    })
    git({
      cwd: root,
      args: [
        'commit',
        '-m',
        'notes',
      ],
    })

    const found = changelog({
      root,
      args: [
        'check',
        '--pr',
        '901',
        '--base',
        'v0.5.0',
      ],
    })

    expect(
      found.status,
      found.stderr,
    ).toBe(0)
  },
)

test(
  'check --fix adds the missing sections, evens out the spacing and dates this pull request\'s note',
  () => {
    const root = repository()
    write({
      root,
      file: '2026-12-01-901-faster-boards.md',
      text: '## New\n* **Faster boards.** Boards open faster.   \n\n\n## Internal\n',
    })
    const fixed = changelog({
      root,
      args: [
        'check',
        '--fix',
        '--pr',
        '901',
        '--base',
        'main',
        '--date',
        '2026-12-20',
      ],
    })

    expect(
      fixed.status,
      fixed.stderr,
    ).toBe(0)
    expect(notes({ root })).toEqual(['2026-12-20-901-faster-boards.md'])
    expect(readFileSync(
      join(
        root,
        NOTES,
        '2026-12-20-901-faster-boards.md',
      ),
      'utf8',
    )).toBe(note({ newItem: '- **Faster boards.** Boards open faster.' }))
  },
)

test(
  'release joins the notes newest first by section, folds For agents and Internal, and empties the folder',
  () => {
    const root = repository()
    write({
      root,
      file: '2026-12-20-901-boards.md',
      text: note({
        newItem: '- **Faster boards.** Boards open faster.',
        fixed: '- **Earlier fix.** Boards stay open.\n  ![Board](https://example.test/board.png)\n- **Video.** Watch the board.\n  <video src="https://example.test/board.mp4"></video>',
        agents: '- Boards load lazily now.',
      }),
    })
    write({
      root,
      file: '2026-12-21-905-freeze.md',
      text: note({
        fixed: '- **No more freezes.** The server keeps answering.\n\n  ![The server under load](https://example.test/load.mp4)',
        internal: '- **Retry the download.** CI retries once.',
      }),
    })
    const released = changelog({
      root,
      args: ['release'],
    })

    expect(
      released.status,
      released.stderr,
    ).toBe(0)
    expect(notes({ root })).toEqual([])
    expect(readFileSync(
      join(
        root,
        'changelog',
        '0.6.0.md',
      ),
      'utf8',
    )).toBe(`# Othrys 0.6.0: {title}

{text}

## New

- **Faster boards.** Boards open faster. (2026-12-20, #901)

## Fixed

- **No more freezes.** The server keeps answering. (2026-12-21, #905)

  ![The server under load](https://example.test/load.mp4)
- **Earlier fix.** Boards stay open. (2026-12-20, #901)
  ![Board](https://example.test/board.png)
- **Video.** Watch the board. (2026-12-20, #901)
  <video src="https://example.test/board.mp4"></video>

<details><summary>For agents</summary>

- Boards load lazily now. (2026-12-20, #901)

</details>

<details><summary>Internal</summary>

- **Retry the download.** CI retries once. (2026-12-21, #905)

</details>
`)

    const unwritten = changelog({
      root,
      args: ['check'],
    })

    expect(unwritten.status).toBe(1)
    expect(unwritten.stderr).toContain('changelog/0.6.0.md: replace {title}')
  },
)

test(
  'a release with only fixes is a patch',
  () => {
    const root = repository()
    write({
      root,
      file: '2026-12-21-905-freeze.md',
      text: note({ fixed: '- **No more freezes.** The server keeps answering.' }),
    })

    expect(changelog({
      root,
      args: ['release'],
    }).status).toBe(0)
    expect(existsSync(join(
      root,
      'changelog',
      '0.5.1.md',
    ))).toBe(true)
  },
)

test(
  'an explicit release version works without a previous tag',
  () => {
    const root = repository()
    git({
      cwd: root,
      args: [
        'tag',
        '-d',
        'v0.5.0',
      ],
    })
    write({
      root,
      file: '2026-12-21-905-freeze.md',
      text: note({ fixed: '- **No more freezes.** The server keeps answering.' }),
    })
    const result = changelog({
      root,
      args: [
        'release',
        '0.6.0',
      ],
    })

    expect(
      result.status,
      result.stderr,
    ).toBe(0)
    expect(existsSync(join(
      root,
      'changelog',
      '0.6.0.md',
    ))).toBe(true)
  },
)

test(
  'release refuses invalid notes without removing them',
  () => {
    const root = repository()
    const file = '2026-12-21-905-freeze.md'
    write({
      root,
      file,
      text: note({ fixed: 'The server keeps answering.' }),
    })
    const result = changelog({
      root,
      args: ['release'],
    })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('Fixed must be Nothing. or a list of items')
    expect(notes({ root })).toContain(file)

    const invalidVersion = changelog({
      root,
      args: [
        'release',
        '../unexpected',
      ],
    })

    expect(invalidVersion.status).toBe(1)
    expect(invalidVersion.stderr).toContain('Version must be')
    expect(notes({ root })).toContain(file)
  },
)

test(
  'check --fix refuses to overwrite a note when renaming',
  () => {
    const root = repository()
    const existing = '2026-12-20-901-boards.md'
    const original = '2026-12-01-901-boards.md'
    const kept = note({ fixed: '- **Existing.** Keep this note.' })
    write({
      root,
      file: existing,
      text: kept,
    })
    write({
      root,
      file: original,
      text: note({ newItem: '- **New.** Keep this too.' }),
    })
    const result = changelog({
      root,
      args: [
        'check',
        '--fix',
        '--pr',
        '901',
        '--base',
        'main',
        '--date',
        '2026-12-20',
      ],
    })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('already exists')
    expect(readFileSync(
      join(
        root,
        NOTES,
        existing,
      ),
      'utf8',
    )).toBe(kept)
    expect(notes({ root })).toContain(original)
  },
)

test(
  'a staged note counts as the pull request note',
  () => {
    const root = repository()
    write({
      root,
      file: '2026-12-20-901-boards.md',
      text: note({}),
    })
    git({
      cwd: root,
      args: [
        'add',
        NOTES,
      ],
    })
    const result = changelog({
      root,
      args: [
        'check',
        '--pr',
        '901',
        '--base',
        'main',
      ],
    })

    expect(
      result.status,
      result.stderr,
    ).toBe(0)
  },
)

test(
  'a staged note removed from the working tree does not count',
  () => {
    const root = repository()
    const file = '2026-12-20-901-boards.md'
    write({
      root,
      file,
      text: note({}),
    })
    git({
      cwd: root,
      args: [
        'add',
        NOTES,
      ],
    })
    rmSync(join(
      root,
      NOTES,
      file,
    ))

    const result = changelog({
      root,
      args: [
        'check',
        '--pr',
        '901',
        '--base',
        'main',
      ],
    })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('This pull request has no note')
  },
)

test(
  'release keeps notes when the latest tag is not a release version',
  () => {
    const root = repository()
    git({
      cwd: root,
      args: [
        'tag',
        '-d',
        'v0.5.0',
      ],
    })
    git({
      cwd: root,
      args: [
        'tag',
        'v0.5.0.1',
      ],
    })
    const file = '2026-12-21-905-freeze.md'
    write({
      root,
      file,
      text: note({ fixed: '- **Fixed.** The server answers.' }),
    })

    const result = changelog({
      root,
      args: ['release'],
    })

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('valid release version or release tag')
    expect(notes({ root })).toContain(file)
    expect(existsSync(join(
      root,
      'changelog',
      'NaN.NaN.NaN.md',
    ))).toBe(false)
  },
)
