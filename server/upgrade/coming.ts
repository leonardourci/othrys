import { changelogOf, type Changelog } from '#changelog/notes.ts'
import { git } from './runner.ts'

const CHANGELOG_FOLDER = 'changelog'

async function changelogAt({
  root,
  commit,
}: {
  root: string
  commit: string
}): Promise<Changelog> {
  const paths = (await git({
    root,
    args: [
      'ls-tree',
      '-r',
      '--name-only',
      commit,
      '--',
      CHANGELOG_FOLDER,
    ],
  })).split('\n')
    .filter(path => path.endsWith('.md'))
  const files = await Promise.all(paths.map(async path => [
    path,
    await git({
      root,
      args: [
        'show',
        `${commit}:${path}`,
      ],
    }),
  ]))

  return changelogOf({ files: Object.fromEntries(files) })
}

async function fetchCommit({
  root,
  commit,
}: {
  root: string
  commit: string
}) {
  try {
    await git({
      root,
      args: [
        'cat-file',
        '-e',
        `${commit}^{commit}`,
      ],
    })
  } catch {
    await git({
      root,
      args: [
        'fetch',
        '--quiet',
        '--no-tags',
        '--no-write-fetch-head',
        'origin',
        commit,
      ],
    })
  }
}

// The changes an upgrade to target would bring: its notes the checkout's HEAD lacks. Undefined when git cannot read them.
export async function comingChanges({
  root,
  target,
}: {
  root: string
  target: string
}): Promise<Changelog | undefined> {
  try {
    await fetchCommit({
      root,
      commit: target,
    })
    const [
      coming,
      installed,
    ] = await Promise.all([
      changelogAt({
        root,
        commit: target,
      }),
      changelogAt({
        root,
        commit: 'HEAD',
      }),
    ])
    const have = new Set(installed.items.map(item => item.key))

    return {
      ...coming,
      items: coming.items.filter(item => !have.has(item.key)),
    }
  } catch {
    return undefined
  }
}
