import { execFileSync } from 'node:child_process'
import { basename, dirname } from 'node:path'

// A file that moved changes the path in a mock, not the mock.
const MODULE_PATH = "'#[^']+'"
const MOVED_MOCK = `^ *(${MODULE_PATH},|const [A-Za-z]+ = await vi\\.importActual<typeof import\\(${MODULE_PATH}\\)>\\(${MODULE_PATH}\\))$`
const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm

const RENAME_FIELDS = 3
const linesByFile = new Map()
const renamesByRepository = new Map()

const git = ({
  folder,
  args,
}) => execFileSync(
  'git',
  args,
  {
    encoding: 'utf8',
    cwd: folder,
  },
)

const pathBeforeMove = ({ file }) => {
  const repository = git({
    folder: dirname(file),
    args: [
      'rev-parse',
      '--show-toplevel',
    ],
  }).trim()

  if (!renamesByRepository.has(repository)) {
    renamesByRepository.set(
      repository,
      git({
        folder: repository,
        args: [
          'diff',
          '--merge-base',
          '--find-renames',
          '--diff-filter=R',
          '--name-status',
          '-z',
          'origin/main',
        ],
      }).split('\0'),
    )
  }

  const renamesOfBranch = renamesByRepository.get(repository)

  return renamesOfBranch.find((
    _field,
    index,
    fields,
  ) => index % RENAME_FIELDS === 1 && file.endsWith(`/${fields[index + 1]}`))
}

export default function changedLines({ file }) {
  if (!linesByFile.has(file)) {
    linesByFile.set(
      file,
      readChangedLines({ file }),
    )
  }

  return linesByFile.get(file)
}

function readChangedLines({ file }) {
  const folder = dirname(file)
  const here = `:(literal)${basename(file)}`

  if (git({
    folder,
    args: [
      'ls-files',
      '--others',
      '--exclude-standard',
      '--',
      here,
    ],
  })) {
    return 'all'
  }

  const before = pathBeforeMove({ file })
  const diff = git({
    folder,
    args: [
      'diff',
      '--merge-base',
      '--find-renames',
      '-U0',
      '--no-color',
      '--no-ext-diff',
      `--ignore-matching-lines=${MOVED_MOCK}`,
      'origin/main',
      '--',
      here,
      ...before ? [`:(top,literal)${before}`] : [],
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
