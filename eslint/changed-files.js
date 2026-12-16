import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL(
  '../',
  import.meta.url,
))

const git = ({ args }) => execFileSync(
  'git',
  args,
  {
    encoding: 'utf8',
    cwd: ROOT,
  },
)

export default function changedFiles() {
  const changed = git({
    args: [
      'diff',
      '--merge-base',
      '--name-only',
      '-z',
      '--diff-filter=ACMRT',
      'origin/main',
      '--',
      'ui/',
    ],
  })
  const untracked = git({
    args: [
      'ls-files',
      '--others',
      '--exclude-standard',
      '-z',
      '--',
      'ui/',
    ],
  })

  const paths = (changed + untracked).split('\0').filter(Boolean)

  return new Set(paths.map(file => resolve(
    ROOT,
    file,
  )))
}
