import { execFileSync } from 'node:child_process'
import { basename, dirname } from 'node:path'

// A file that moved changes the path in a mock, not the mock.
const MODULE_PATH = "'#[^']+'"
const MOVED_MOCK = `^ *(${MODULE_PATH},|const [A-Za-z]+ = await vi\\.importActual<typeof import\\(${MODULE_PATH}\\)>\\(${MODULE_PATH}\\))$`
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
      `--ignore-matching-lines=${MOVED_MOCK}`,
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
