import { execFileSync } from 'node:child_process'

const git = ({ args }) => execFileSync(
  'git',
  args,
  {
    encoding: 'utf8',
    stdio: [
      'ignore',
      'pipe',
      'ignore',
    ],
  },
).trim()

// Files that differ from main, committed or not, plus new untracked ones. Anything git cannot answer counts as no changes.
export default function changedFiles() {
  try {
    const base = git({
      args: [
        'merge-base',
        'HEAD',
        'origin/main',
      ],
    })
    const changed = git({
      args: [
        'diff',
        '--name-only',
        '--diff-filter=ACMR',
        base,
      ],
    })
    const untracked = git({
      args: [
        'ls-files',
        '--others',
        '--exclude-standard',
      ],
    })

    return `${changed}\n${untracked}`.split('\n').filter(Boolean)
  } catch {
    return []
  }
}
