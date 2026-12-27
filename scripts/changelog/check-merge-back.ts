import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { changelogOf, NOTES_FOLDER, type ChangelogItem } from '#changelog/notes.ts'

const GIT_TIMEOUT_MS = 30_000
const TEMPLATE = 'changelog/template.md'
const USAGE = 'Usage: pnpm changelog:check-merge-back <main-commit-sha> <release-version>'
const [
  base,
  version,
  ...extra
] = process.argv.slice(2)

if (!base || !/^[0-9a-f]{40}$/.test(base) || !version || !/^\d+\.\d+\.\d+$/.test(version) || extra.length) {
  console.error(USAGE)
  process.exit(2)
}

const git = ({ args }: { args: string[] }) => execFileSync(
  'git',
  args,
  {
    encoding: 'utf8',
    timeout: GIT_TIMEOUT_MS,
  },
)

const itemKey = ({
  pr,
  section,
  text,
}: ChangelogItem) => JSON.stringify([
  pr,
  section,
  text.trim(),
])

function checkMergeBack({
  base,
  version,
}: {
  base: string
  version: string
}) {
  git({
    args: [
      'merge-base',
      '--is-ancestor',
      base,
      'HEAD',
    ],
  })
  const release = `changelog/${version}.md`
  const template = git({
    args: [
      'show',
      `${base}:${TEMPLATE}`,
    ],
  })
  const released = changelogOf({
    files: {
      [TEMPLATE]: template,
      [release]: readFileSync(
        release,
        'utf8',
      ),
    },
    merged: new Map(),
  }).items

  if (!released.length) {
    throw new Error(`${release}: no linked release items; generate the release notes before checking the merge-back.`)
  }

  const included = new Set(released.map(itemKey))
  const paths = git({
    args: [
      'ls-tree',
      '-r',
      '--name-only',
      '-z',
      base,
      '--',
      NOTES_FOLDER,
    ],
  })
    .split('\0')
    .filter(path => path.endsWith('.md'))
  const removed: string[] = []
  const kept: string[] = []

  for (const path of paths) {
    const original = git({
      args: [
        'show',
        `${base}:${path}`,
      ],
    })
    const items = changelogOf({
      files: {
        [TEMPLATE]: template,
        [path]: original,
      },
      merged: new Map(),
    }).items
    const fullyIncluded = items.length > 0 && items.every(item => included.has(itemKey(item)))
    const current = existsSync(path) ? readFileSync(
      path,
      'utf8',
    ) : undefined

    if (fullyIncluded) {
      if (current !== undefined) {
        throw new Error(`${path}: already included in ${release}; remove its next note.`)
      }

      removed.push(path)

      continue
    }

    if (current === undefined) {
      throw new Error(`${path}: not fully included in ${release}; restore its next note.`)
    }

    if (current !== original) {
      throw new Error(`${path}: an unreleased main note changed; restore its original contents.`)
    }

    kept.push(path)
  }

  console.log(`Verified notes: ${removed.length} released and removed; ${kept.length} unreleased and unchanged.`)
}

try {
  checkMergeBack({
    base,
    version,
  })
} catch (error) {
  console.error(error instanceof Error ? error.message.replaceAll(
    '\n',
    ' ',
  ) : String(error))
  process.exitCode = 1
}
