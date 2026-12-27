import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { writeRecord } from './fixtures/write-record.ts'
import type { Titan } from './othrys.ts'
import { createProject } from './projects.ts'
import { columnOf, editSettings } from './settings-file.ts'
import { git } from './upgrade.ts'

const CONFIGURATION = {
  commands: { tests: 'npm test' },
  kinds: [
    {
      name: 'docs',
      match: ['docs/**'],
      commands: [],
      checks: [],
    },
    {
      name: 'code',
      match: ['**'],
      commands: ['tests'],
      checks: ['Tests'],
    },
  ],
}

export const configurationText = ({ ...changes }: Record<string, unknown> = {}) => `${JSON.stringify(
  {
    ...CONFIGURATION,
    ...changes,
  },
  null,
  2,
)}\n`

const OWN_DESLOP = join(
  import.meta.dirname,
  '..',
  '..',
  'node_modules',
  '.bin',
  'deslop',
)

export function installDeslop({
  path,
  script = `exec '${OWN_DESLOP}' "$@"`,
}: {
  path: string
  script?: string
}): void {
  const bin = join(
    path,
    'node_modules',
    '.bin',
  )
  mkdirSync(
    bin,
    { recursive: true },
  )
  writeFileSync(
    join(
      bin,
      'deslop',
    ),
    `#!/bin/sh\n${script}\n`,
    { mode: 0o755 },
  )
}

// A project whose deslop answers for real, and its repository o/<name> on the fake GitHub.
export async function configuredProject({
  titan,
  github,
  name,
  text = configurationText(),
}: {
  titan: Titan
  github: string
  name: string
  text?: string
}) {
  const path = await createProject({
    titan,
    landing: 'pr',
    name,
  })
  const file = join(
    path,
    'deslop.config.json',
  )
  writeFileSync(
    file,
    text,
  )
  installDeslop({ path })
  git({
    cwd: path,
    args: [
      'remote',
      'set-url',
      'origin',
      `https://github.com/o/${name}.git`,
    ],
  })
  const project = columnOf({ path })!
  editSettings({
    change: ({ document }) => {
      document.projects[project]!.github = [`o/${name}`]
    },
  })
  const folder = join(
    github,
    'o',
    name,
  )
  mkdirSync(
    folder,
    { recursive: true },
  )
  writeRecord({
    file: join(
      folder,
      'files.json',
    ),
    content: JSON.stringify({ main: { 'deslop.config.json': text } }),
  })

  return {
    path,
    file,
    project,
    folder,
  }
}
