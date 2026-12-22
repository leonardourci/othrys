import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/

const git = ({
  cwd,
  args,
}) => execFileSync(
  'git',
  args,
  {
    encoding: 'utf8',
    cwd,
  },
)

// Untracked files count as changed on every line, so the map holds 'all' for them.
export default function changedLines({
  cwd,
  folder,
}) {
  const root = git({
    cwd,
    args: [
      'rev-parse',
      '--show-toplevel',
    ],
  }).trim()
  const diff = git({
    cwd: root,
    args: [
      '-c',
      'core.quotePath=false',
      'diff',
      '--merge-base',
      '-U0',
      '--no-color',
      '--no-ext-diff',
      '--diff-filter=ACMRT',
      'origin/main',
      '--',
      folder,
    ],
  }).split('\n')
  const untracked = git({
    cwd: root,
    args: [
      'ls-files',
      '--others',
      '--exclude-standard',
      '-z',
      '--',
      folder,
    ],
  }).split('\0')
    .filter(Boolean)
  const lines = new Map()
  let current = new Set()

  diff.forEach((row, index) => {
    if (row.startsWith('+++ b/') && diff[index - 1]?.startsWith('--- ')) {
      current = new Set()
      lines.set(
        resolve(
          root,
          row.slice('+++ b/'.length),
        ),
        current,
      )
    }

    const hunk = HUNK.exec(row)

    if (hunk) {
      const start = Number(hunk[1])
      const count = hunk[2] === undefined ? 1 : Number(hunk[2])

      for (let line = start; line < start + count; line += 1) {
        current.add(line)
      }
    }
  })

  for (const file of untracked) {
    lines.set(
      resolve(
        root,
        file,
      ),
      'all',
    )
  }

  return lines
}
