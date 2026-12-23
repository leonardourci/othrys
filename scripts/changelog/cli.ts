import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import {
  emptyNote,
  format,
  hasChanges,
  nextVersion,
  noteFile,
  noteName,
  NOTES_FOLDER,
  PLACEHOLDERS,
  problems,
  readSections,
  releaseText,
  todayUtc,
} from '#changelog/notes.ts'
import { dateMergeNote } from '#changelog/merge-date.ts'

const root = process.cwd()
const VERSION_FILE = /^\d+\.\d+\.\d+\.md$/
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

const git = ({ args }: { args: string[] }) => execFileSync(
  'git',
  args,
  {
    cwd: root,
    encoding: 'utf8',
  },
).trim()

const fail = ({ message }: { message: string }): never => {
  console.error(message)
  process.exit(1)
}

const lines = ({ text }: { text: string }) => text.split('\n').filter(Boolean)

const noteFiles = () => {
  const folder = join(
    root,
    NOTES_FOLDER,
  )

  return existsSync(folder) ? readdirSync(folder).filter(file => file.endsWith('.md'))
    .sort() : []
}

const notePath = ({ file }: { file: string }) => join(
  root,
  NOTES_FOLDER,
  file,
)

function changedNotes({ base }: { base: string }) {
  const changed = ({ filter }: { filter: string }) => lines({
    text: git({
      args: [
        'diff',
        '--name-only',
        `--diff-filter=${filter}`,
        base,
        '--',
        NOTES_FOLDER,
      ],
    }),
  })
  const untracked = lines({
    text: git({
      args: [
        'ls-files',
        '--others',
        '--exclude-standard',
        '--',
        NOTES_FOLDER,
      ],
    }),
  })
  const start = NOTES_FOLDER.length + 1
  const inFolder = ({ paths }: { paths: string[] }) => new Set(paths.map(path => path.slice(start)))

  return {
    added: inFolder({
      paths: [
        ...changed({ filter: 'A' }),
        ...untracked,
      ],
    }),
    edited: inFolder({ paths: changed({ filter: 'MR' }) }),
  }
}

function pullRequestNumber({ pr }: { pr?: string }) {
  if (pr) {
    return Number(pr)
  }

  try {
    return Number(execFileSync(
      'gh',
      [
        'pr',
        'view',
        '--json',
        'number',
        '--jq',
        '.number',
      ],
      {
        cwd: root,
        encoding: 'utf8',
      },
    ).trim())
  } catch {
    return fail({ message: 'No pull request found for this branch. Open the draft first, or pass --pr <number>.' })
  }
}

function newNote({
  slug,
  pr,
  date,
}: {
  slug?: string
  pr?: string
  date: string
}) {
  if (!slug || !SLUG.test(slug)) {
    return fail({ message: 'Name the note in lowercase words joined by dashes: pnpm changelog new <name>' })
  }

  const file = noteFile({
    date,
    pr: pullRequestNumber({ pr }),
    slug,
  })
  const sections = readSections({ root })
  const nameProblems = problems({
    file,
    text: emptyNote({ sections }),
    sections,
  })

  if (nameProblems.length) {
    return fail({ message: nameProblems.join('\n') })
  }

  mkdirSync(
    join(
      root,
      NOTES_FOLDER,
    ),
    { recursive: true },
  )
  writeFileSync(
    notePath({ file }),
    emptyNote({ sections }),
    { flag: 'wx' },
  )
  console.log(`Wrote ${NOTES_FOLDER}/${file}`)
}

function check({
  fix,
  pr,
  base,
  date,
}: {
  fix: boolean
  pr?: string
  base?: string
  date: string
}) {
  const sections = readSections({ root })
  const number = pr === undefined ? undefined : Number(pr)
  const from = base ?? (number === undefined ? undefined : git({
    args: [
      'merge-base',
      'origin/main',
      'HEAD',
    ],
  }))
  const changed = from ? changedNotes({ base: from }) : undefined
  const found: string[] = []
  const current = new Set(changed ? [
    ...changed.added,
    ...changed.edited,
  ] : [])

  for (const original of noteFiles()) {
    let file = original

    if (fix) {
      writeFileSync(
        notePath({ file }),
        format({
          text: readFileSync(
            notePath({ file }),
            'utf8',
          ),
          sections,
        }),
      )
      const name = noteName({ file })

      if (name && name.pr === number && changed?.added.has(original)) {
        const target = noteFile({
          ...name,
          date,
        })

        const nameProblems = problems({
          file: target,
          text: emptyNote({ sections }),
          sections,
        })

        if (nameProblems.length) {
          fail({ message: nameProblems.join('\n') })
        }

        if (target !== original && existsSync(notePath({ file: target }))) {
          fail({ message: `${NOTES_FOLDER}/${target} already exists; refusing to overwrite it` })
        }

        file = target
        renameSync(
          notePath({ file: original }),
          notePath({ file }),
        )
        current.delete(original)
        current.add(file)
      }
    }

    found.push(...problems({
      file,
      text: readFileSync(
        notePath({ file }),
        'utf8',
      ),
      sections,
    }).map(problem => `${NOTES_FOLDER}/${file}: ${problem}`))
  }

  const hasOwn = [...current].some(file => noteName({ file })?.pr === number
    && existsSync(notePath({ file })))

  if (number !== undefined && changed && !hasOwn) {
    found.push(`This pull request has no note in ${NOTES_FOLDER}/: run pnpm changelog new <name>`)

    for (const file of current) {
      found.push(`${NOTES_FOLDER}/${file}: changed note`)
    }
  }

  for (const file of readdirSync(join(
    root,
    'changelog',
  )).filter(name => VERSION_FILE.test(name))) {
    const text = readFileSync(
      join(
        root,
        'changelog',
        file,
      ),
      'utf8',
    )

    for (const placeholder of PLACEHOLDERS.filter(value => text.includes(value))) {
      found.push(`changelog/${file}: replace ${placeholder}`)
    }
  }

  if (found.length) {
    fail({ message: found.join('\n') })
  }
}

function release({ version }: { version?: string }) {
  if (version !== undefined && !/^\d+\.\d+\.\d+$/.test(version)) {
    fail({ message: 'Version must be in the form <major>.<minor>.<patch>.' })
  }

  const sections = readSections({ root })
  const notes = noteFiles().map(file => ({
    note: noteName({ file }) ?? fail({ message: `${NOTES_FOLDER}/${file}: run pnpm changelog check first` }),
    text: readFileSync(
      notePath({ file }),
      'utf8',
    ),
    file,
  }))

  if (!notes.length) {
    fail({ message: `No notes in ${NOTES_FOLDER}/ to release.` })
  }

  const invalid = notes.flatMap(({
    file,
    text,
  }) => problems({
    file,
    text,
    sections,
  }).map(problem => `${NOTES_FOLDER}/${file}: ${problem}`))

  if (invalid.length) {
    fail({ message: invalid.join('\n') })
  }

  const last = version === undefined ? git({
    args: [
      'describe',
      '--tags',
      '--abbrev=0',
      '--match=v*',
    ],
  }) : undefined
  const newFormat = last !== undefined && !!git({
    args: [
      'diff',
      '--name-only',
      last,
      'HEAD',
      '--',
      'server/store/home-format.json',
    ],
  })
  const minor = newFormat || notes.some(({ text }) => [
    'New',
    'Improved',
  ].some(section => hasChanges({
    text,
    section,
  })))
  const target = last === undefined ? version : nextVersion({
    last,
    minor,
  })

  if (target === undefined || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(target)) {
    return fail({ message: 'A valid release version or release tag is required.' })
  }

  const file = join(
    root,
    'changelog',
    `${target}.md`,
  )
  writeFileSync(
    file,
    releaseText({
      version: target,
      heading: readFileSync(
        join(
          root,
          'changelog/release-template.md',
        ),
        'utf8',
      ),
      notes,
      sections,
    }),
    { flag: 'wx' },
  )

  for (const note of notes) {
    rmSync(notePath({ file: note.file }))
  }

  console.log(`Wrote changelog/${target}.md from ${notes.length} notes; write its title and text.`)
}

async function dateNote({
  pr,
  today,
}: {
  pr?: string
  today: string
}) {
  const repo = execFileSync(
    'gh',
    [
      'repo',
      'view',
      '--json',
      'nameWithOwner',
      '--jq',
      '.nameWithOwner',
    ],
    {
      cwd: root,
      encoding: 'utf8',
    },
  ).trim()
  const number = pullRequestNumber({ pr })
  const dated = await dateMergeNote({
    url: `https://github.com/${repo}/pull/${number}`,
    today,
  })

  if (!dated) {
    console.log(`#${number} has no note to move to ${today}.`)

    return
  }

  for (const note of dated.moved) {
    console.log(`Moved ${note.from} to ${note.to} in ${dated.commit}.`)
  }
}

const {
  values,
  positionals,
} = parseArgs({
  allowPositionals: true,
  options: {
    fix: { type: 'boolean' },
    pr: { type: 'string' },
    base: { type: 'string' },
    date: { type: 'string' },
  },
})
const [
  command,
  argument,
] = positionals
const date = values.date ?? todayUtc()

if (command === 'new') {
  newNote({
    slug: argument,
    pr: values.pr,
    date,
  })
} else if (command === 'check') {
  check({
    fix: values.fix === true,
    pr: values.pr,
    base: values.base,
    date,
  })
} else if (command === 'release') {
  release({ version: argument })
} else if (command === 'date') {
  await dateNote({
    pr: argument ?? values.pr,
    today: date,
  })
} else {
  fail({ message: 'Usage: pnpm changelog new <name> [--pr <number>] | check [--fix] [--pr <number> [--base <ref>]] | date [<number>] | release [<version>]' })
}
