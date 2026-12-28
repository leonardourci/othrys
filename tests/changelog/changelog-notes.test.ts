// Runs for: apps/server/changelog, apps/server/upgrade, apps/web/src/changelog, scripts/changelog
// Holds: `pnpm changelog` on a scratch repository: a new note's sections, every problem the check names, the note a pull request must add, `check --fix` formatting, and a release's order, folding and version.
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, test } from 'vitest'
import { changelogData } from '#changelog/notes.ts'
import { changelog, note, notes, NOTES, repository, write } from '../setup/changelog.ts'
import { git } from '../setup/upgrade.ts'

const CHILD_PROCESS_TIMEOUT_MS = 30_000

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
  'new refuses a malformed date',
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
  'check --fix adds the missing sections and evens out the spacing',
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
      ],
    })

    expect(
      fixed.status,
      fixed.stderr,
    ).toBe(0)
    expect(readFileSync(
      join(
        root,
        NOTES,
        '2026-12-01-901-faster-boards.md',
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

- **Faster boards.** Boards open faster. (2026-12-20, [#901](https://github.com/leonardourci/othrys/pull/901))

## Fixed

- **No more freezes.** The server keeps answering. (2026-12-21, [#905](https://github.com/leonardourci/othrys/pull/905))

  ![The server under load](https://example.test/load.mp4)
- **Earlier fix.** Boards stay open. (2026-12-20, [#901](https://github.com/leonardourci/othrys/pull/901))
  ![Board](https://example.test/board.png)
- **Video.** Watch the board. (2026-12-20, [#901](https://github.com/leonardourci/othrys/pull/901))
  <video src="https://example.test/board.mp4"></video>

<details><summary>For agents</summary>

- Boards load lazily now. (2026-12-20, [#901](https://github.com/leonardourci/othrys/pull/901))

</details>

<details><summary>Internal</summary>

- **Retry the download.** CI retries once. (2026-12-21, [#905](https://github.com/leonardourci/othrys/pull/905))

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
  'the check refuses an item longer than its section allows and names it, counting every paragraph after the bold title but no image or video',
  () => {
    const root = repository()
    const sentence = ({ length }: { length: number }) => `${'a'.repeat(length - 1)}.`
    write({
      root,
      file: '2026-12-20-901-long.md',
      text: note({
        newItem: `- **A title that does not count.** ${sentence({ length: 160 })}`,
        fixed: `- **Too long.** ${sentence({ length: 161 })}\n- **Two paragraphs.** ${sentence({ length: 100 })}\n\n  ${sentence({ length: 100 })}`,
        internal: `- **With an image.** ${sentence({ length: 160 })}\n  ![Board](https://example.test/board.png)\n  <video src="https://example.test/board.mp4"></video>`,
        agents: `- **Plain item.** ${sentence({ length: 225 })}`,
      }),
    })
    const checked = changelog({
      root,
      args: ['check'],
    })

    expect(checked.status).toBe(1)
    expect(checked.stderr).toContain('Fixed: "Too long." has 161 characters after its title; keep it to 160, one short sentence, and leave the rest in the pull request')
    expect(checked.stderr).toContain(`For agents: "**Plain item.** ${'a'.repeat(24)}…" has 241 characters; keep it to 240`)
    expect(checked.stderr).toContain('Fixed: "Two paragraphs." has 201 characters after its title; keep it to 160')
    expect(checked.stderr).not.toContain('A title that does not count')
    expect(checked.stderr).not.toContain('With an image')
  },
)

test(
  'the What\'s new data lists later notes and released items newest first, with each release\'s title and text',
  () => {
    const root = repository()
    write({
      root,
      file: '2026-12-20-901-boards.md',
      text: note({
        newItem: '- **Faster boards.** Boards open faster.',
        agents: '- Boards load lazily now.',
      }),
    })
    write({
      root,
      file: '2026-12-21-905-freeze.md',
      text: note({ fixed: '- **No more freezes.** The server keeps answering.\n\n  ![The server under load](https://example.test/load.mp4)' }),
    })
    expect(changelog({
      root,
      args: ['release'],
    }).status).toBe(0)
    const file = join(
      root,
      'changelog',
      '0.6.0.md',
    )
    writeFileSync(
      file,
      readFileSync(
        file,
        'utf8',
      ).replace(
        '{title}',
        'Faster boards',
      )
        .replace(
          '{text}',
          'Boards open at once.',
        ),
    )
    write({
      root,
      file: '2026-12-22-910-gift.md',
      text: note({ newItem: '- **What\'s new.** A gift shows what changed.' }),
    })

    expect(changelogData({ root })).toEqual({
      items: [
        {
          key: '2026-12-22-00000910',
          date: '2026-12-22',
          pr: 910,
          section: 'New',
          fold: false,
          text: '**What\'s new.** A gift shows what changed.',
        },
        {
          key: '2026-12-21-00000905',
          date: '2026-12-21',
          pr: 905,
          section: 'Fixed',
          fold: false,
          text: '**No more freezes.** The server keeps answering.\n\n  ![The server under load](https://example.test/load.mp4)',
          release: '0.6.0',
        },
        {
          key: '2026-12-20-00000901',
          date: '2026-12-20',
          pr: 901,
          section: 'New',
          fold: false,
          text: '**Faster boards.** Boards open faster.',
          release: '0.6.0',
        },
        {
          key: '2026-12-20-00000901',
          date: '2026-12-20',
          pr: 901,
          section: 'For agents',
          fold: true,
          text: 'Boards load lazily now.',
          release: '0.6.0',
        },
      ],
      releases: [
        {
          version: '0.6.0',
          title: 'Faster boards',
          intro: 'Boards open at once.',
        },
      ],
      sections: [
        'New',
        'Improved',
        'Fixed',
        'Upgrade notes',
        'For agents',
        'Internal',
      ],
    })
  },
)

test(
  'a release film link stays in the notes when its poster is not shipped',
  () => {
    const link = '[![Film](https://example.com/poster.jpg)](https://youtu.be/G5OY2t8crwQ)'
    const root = repository()
    writeFileSync(
      join(
        root,
        'changelog',
        '0.4.0.md',
      ),
      `# Othrys 0.4.0: voice input\n\nSpeak now.\n\n${link}\n\n## New\n\n- **Speak your messages.** Use the microphone. (2026-12-12, #688)\n`,
    )

    const [release] = changelogData({ root }).releases

    expect(release.film).toBeUndefined()
    expect(release.intro).toContain(link)
  },
)

test(
  'a released item that names several pull requests belongs to the first',
  () => {
    const root = repository()
    writeFileSync(
      join(
        root,
        'changelog',
        '0.4.0.md',
      ),
      '# Othrys 0.4.0: voice input\n\n## New\n\n- **Speak your messages.** Use the microphone. (2026-12-12, #688, #708)\n',
    )

    expect(changelogData({ root }).items).toEqual([
      {
        key: '2026-12-12-00000688',
        date: '2026-12-12',
        pr: 688,
        section: 'New',
        fold: false,
        text: '**Speak your messages.** Use the microphone.',
        release: '0.4.0',
      },
    ])
  },
)

test(
  'a release with only fixes is a patch, and the What\'s new data and the release date each note the UTC day its pull request merged, keeping the date of a note without a merge',
  () => {
    const root = repository()

    for (const [
      branch,
      merged,
    ] of [
        [
          'freeze',
          '2026-12-19T12:00:00Z',
        ],
        [
          'freeze-again',
          '2026-12-21T23:30:00-05:00',
        ],
      ]) {
      git({
        cwd: root,
        args: [
          'checkout',
          '-b',
          branch!,
        ],
      })
      git({
        cwd: root,
        args: [
          'commit',
          '--allow-empty',
          '-m',
          'Fix the freeze',
        ],
      })
      git({
        cwd: root,
        args: [
          'checkout',
          'main',
        ],
      })
      execFileSync(
        'git',
        [
          '-c',
          'user.name=Test',
          '-c',
          'user.email=test@example.com',
          'merge',
          '--no-ff',
          branch!,
          '-m',
          'Merge pull request #905 from someone/freeze',
        ],
        {
          cwd: root,
          env: {
            ...process.env,
            GIT_COMMITTER_DATE: merged,
          },
        },
      )
    }

    write({
      root,
      file: '2026-12-21-905-freeze.md',
      text: note({ fixed: '- **No more freezes.** The server keeps answering.' }),
    })
    write({
      root,
      file: '2026-12-20-901-boards.md',
      text: note({ fixed: '- **Boards stay open.** Closing a task keeps its board.' }),
    })

    expect(changelogData({ root }).items.map(item => item.key)).toEqual([
      '2026-12-22-00000905',
      '2026-12-20-00000901',
    ])

    const withoutHistory = join(
      mkdtempSync(join(
        tmpdir(),
        'changelog-',
      )),
      'changelog',
    )
    cpSync(
      join(
        root,
        'changelog',
      ),
      withoutHistory,
      { recursive: true },
    )
    expect(changelogData({ root: dirname(withoutHistory) }).items.map(item => item.key)).toEqual([
      '2026-12-21-00000905',
      '2026-12-20-00000901',
    ])

    const released = changelog({
      root,
      args: ['release'],
    })

    expect(
      released.status,
      released.stderr,
    ).toBe(0)
    expect(released.stdout).toContain(`${NOTES}/2026-12-21-905-freeze.md: dated 2026-12-22, the day #905 merged`)
    expect(released.stdout).toContain('package.json: version 0.5.0 -> 0.5.1')
    expect(JSON.parse(readFileSync(
      join(
        root,
        'package.json',
      ),
      'utf8',
    )).version).toBe('0.5.1')
    const text = readFileSync(
      join(
        root,
        'changelog',
        '0.5.1.md',
      ),
      'utf8',
    )
    expect(text).toContain('- **No more freezes.** The server keeps answering. (2026-12-22, [#905](https://github.com/leonardourci/othrys/pull/905))')
    expect(text).toContain('- **Boards stay open.** Closing a task keeps its board. (2026-12-20, [#901](https://github.com/leonardourci/othrys/pull/901))')
  },
)

test(
  'a release pull request, which adds the version file and removes the notes, needs no note of its own',
  () => {
    const root = repository()
    write({
      root,
      file: '2026-12-21-905-freeze.md',
      text: note({ fixed: '- **No more freezes.** The server keeps answering.' }),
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
    expect(changelog({
      root,
      args: ['release'],
    }).status).toBe(0)
    const file = join(
      root,
      'changelog',
      '0.5.1.md',
    )
    writeFileSync(
      file,
      readFileSync(
        file,
        'utf8',
      ).replace(
        '{title}',
        'No more freezes',
      )
        .replace(
          '{text}',
          'The server keeps answering.',
        ),
    )
    const unstaged = changelog({
      root,
      args: [
        'check',
        '--pr',
        '950',
        '--base',
        'main',
      ],
    })
    expect(
      unstaged.status,
      unstaged.stderr,
    ).toBe(0)
    git({
      cwd: root,
      args: [
        'add',
        '-A',
      ],
    })

    const result = changelog({
      root,
      args: [
        'check',
        '--pr',
        '950',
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

function mergeBackRepository() {
  const root = repository()
  const releasedNote = '2026-12-20-901-fix.md'
  const futureNote = '2026-12-20-905-feature.md'
  const releasedText = note({
    fixed: '- **First reply.** The first message gets an answer.',
    agents: '- Keep the selected agent.',
  })
  const futureText = note({ newItem: '- **New board.** Open another board.' })
  write({
    root,
    file: releasedNote,
    text: releasedText,
  })
  write({
    root,
    file: futureNote,
    text: futureText,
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
      'Main fixes and features',
    ],
  })
  const base = git({
    cwd: root,
    args: [
      'rev-parse',
      'HEAD',
    ],
  })
  git({
    cwd: root,
    args: [
      'switch',
      '-c',
      'patch',
      'v0.5.0',
    ],
  })
  mkdirSync(
    join(
      root,
      NOTES,
    ),
    { recursive: true },
  )
  write({
    root,
    file: releasedNote,
    text: releasedText,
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
      'Pick the fix',
    ],
  })
  const release = changelog({
    root,
    args: [
      'release',
      '0.6.1',
    ],
  })
  expect(
    release.status,
    release.stderr,
  ).toBe(0)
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
      'Prepare patch release',
    ],
  })
  git({
    cwd: root,
    args: [
      'switch',
      'main',
    ],
  })
  git({
    cwd: root,
    args: [
      'merge',
      '--no-ff',
      'patch',
      '-m',
      'Merge patch tip',
    ],
  })
  const releasedPath = join(
    root,
    NOTES,
    releasedNote,
  )
  const futurePath = join(
    root,
    NOTES,
    futureNote,
  )
  expect(existsSync(releasedPath)).toBe(true)
  rmSync(releasedPath)

  return {
    root,
    base,
    releasedPath,
    futurePath,
    releasedText,
    futureText,
  }
}

const checkMergeBack = ({
  root,
  base,
}: {
  root: string
  base: string
}) => spawnSync(
  process.execPath,
  [
    '--conditions=source',
    join(
      import.meta.dirname,
      '..',
      '..',
      'scripts/changelog/check-merge-back.ts',
    ),
    base,
    '0.6.1',
  ],
  {
    cwd: root,
    encoding: 'utf8',
    timeout: CHILD_PROCESS_TIMEOUT_MS,
  },
)

test(
  'the merge-back check accepts exactly the released notes removed and other main notes unchanged',
  () => {
    const fixture = mergeBackRepository()
    const result = checkMergeBack(fixture)
    expect(
      result.status,
      result.stderr,
    ).toBe(0)
    expect(result.stdout).toContain('Verified notes: 1 released and removed; 1 unreleased and unchanged.')
    expect(readFileSync(
      fixture.futurePath,
      'utf8',
    )).toBe(fixture.futureText)
  },
)

test(
  'the merge-back check refuses an unreleased note removed or changed, without repairing it',
  () => {
    const fixture = mergeBackRepository()
    rmSync(fixture.futurePath)
    const missing = checkMergeBack(fixture)
    expect(missing.status).toBe(1)
    expect(missing.stderr).toContain('905-feature.md: not fully included')
    expect(existsSync(fixture.futurePath)).toBe(false)
    writeFileSync(
      fixture.futurePath,
      fixture.futureText + '\n',
    )
    const changed = checkMergeBack(fixture)
    expect(changed.status).toBe(1)
    expect(changed.stderr).toContain('905-feature.md: an unreleased main note changed')
    expect(readFileSync(
      fixture.futurePath,
      'utf8',
    )).toBe(fixture.futureText + '\n')
  },
)

test(
  'the merge-back check refuses a retained duplicate or an incompletely released note',
  () => {
    const fixture = mergeBackRepository()
    writeFileSync(
      fixture.releasedPath,
      fixture.releasedText,
    )
    const duplicate = checkMergeBack(fixture)
    expect(duplicate.status).toBe(1)
    expect(duplicate.stderr).toContain('901-fix.md: already included')
    rmSync(fixture.releasedPath)
    const releasePath = join(
      fixture.root,
      'changelog/0.6.1.md',
    )
    const text = readFileSync(
      releasePath,
      'utf8',
    ).split('\n')
      .filter(line => !line.startsWith('- Keep the selected agent.'))
      .join('\n')
    writeFileSync(
      releasePath,
      text,
    )
    const incomplete = checkMergeBack(fixture)
    expect(incomplete.status).toBe(1)
    expect(incomplete.stderr).toContain('901-fix.md: not fully included')
  },
)

test(
  'the merge-back check requires a pinned main commit',
  () => {
    const root = repository()
    const result = checkMergeBack({
      root,
      base: 'main',
    })
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('Usage: pnpm changelog:check-merge-back')
    expect(notes({ root })).toEqual([])
  },
)
