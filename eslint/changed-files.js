import { execFileSync } from 'node:child_process'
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

// Glob patterns for the files under `folder` that this branch adds or edits against origin/main, untracked ones included.
export default function changedFiles({ folder }) {
  const changed = git({
    args: [
      'diff',
      '--merge-base',
      '--name-only',
      '-z',
      '--diff-filter=ACMRT',
      'origin/main',
      '--',
      folder,
    ],
  })
  const untracked = git({
    args: [
      'ls-files',
      '--others',
      '--exclude-standard',
      '-z',
      '--',
      folder,
    ],
  })

  return (changed + untracked).split('\0')
    .filter(Boolean)
    .map(file => file.replace(
      /[*?[\]{}()!+@\\]/g,
      '\\$&',
    ))
}
