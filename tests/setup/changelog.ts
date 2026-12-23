import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { git } from './upgrade.ts'

const SCRIPT = join(
  import.meta.dirname,
  '..',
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
export const NOTES = 'changelog/next'

export const note = ({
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

export function repository() {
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

  writeFileSync(
    join(
      root,
      'package.json',
    ),
    `${JSON.stringify(
      { version: '0.5.0' },
      null,
      2,
    )}\n`,
  )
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

export const changelog = ({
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

export const write = ({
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

export const notes = ({ root }: { root: string }) => readdirSync(join(
  root,
  NOTES,
))
