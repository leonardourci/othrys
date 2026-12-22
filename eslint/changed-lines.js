import { execFileSync } from 'node:child_process'
import { basename, dirname } from 'node:path'

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm

const git = ({
  file,
  args,
}) => execFileSync(
  'git',
  [
    ...args,
    '--',
    `:(literal)${basename(file)}`,
  ],
  {
    encoding: 'utf8',
    cwd: dirname(file),
  },
)

// Read fresh for every file so a long-running ESLint never lints against an old diff.
export default function changedLines({ file }) {
  if (git({
    file,
    args: [
      'ls-files',
      '--others',
      '--exclude-standard',
    ],
  })) {
    return 'all'
  }

  const diff = git({
    file,
    args: [
      'diff',
      '--merge-base',
      '-U0',
      '--no-color',
      '--no-ext-diff',
      'origin/main',
    ],
  })

  return new Set([...diff.matchAll(HUNK)].flatMap(hunk => Array.from(
    { length: Number(hunk[2] ?? 1) },
    (
      _,
      offset,
    ) => Number(hunk[1]) + offset,
  )))
}
