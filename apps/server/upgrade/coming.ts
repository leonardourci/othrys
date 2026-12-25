import { changelogOf, MERGE_LOG, mergeDays, type Changelog } from '#changelog/notes.ts'
import { git } from './runner.ts'

const CHANGELOG_FOLDER = 'changelog'

const TREE_LINE = /^\d+ blob ([0-9a-f]+)\t(.+\.md)$/
const BATCH_HEADER = /^([0-9a-f]+) blob (\d+)$/

async function changelogFiles({
  root,
  commits,
}: {
  root: string
  commits: string[]
}): Promise<Record<string, string>[]> {
  const trees = await Promise.all(commits.map(async commit => (await git({
    root,
    args: [
      'ls-tree',
      '-r',
      commit,
      '--',
      CHANGELOG_FOLDER,
    ],
  })).split('\n')
    .flatMap(line => {
      const found = TREE_LINE.exec(line)

      return found ? [
        {
          blob: found[1],
          path: found[2],
        },
      ] : []
    })))
  const blobs = [...new Set(trees.flat().map(entry => entry.blob))]
  const texts = new Map<string, string>()

  if (blobs.length) {
    const output = Buffer.from(
      await git({
        root,
        args: [
          'cat-file',
          '--batch',
        ],
        input: `${blobs.join('\n')}\n`,
      }),
      'utf8',
    )
    let offset = 0

    while (offset < output.length) {
      const lineEnd = output.indexOf(
        '\n',
        offset,
      )
      const header = BATCH_HEADER.exec(output.subarray(
        offset,
        lineEnd < 0 ? output.length : lineEnd,
      ).toString('utf8'))

      if (!header || lineEnd < 0) {
        throw new Error('git cat-file returned an unexpected object')
      }

      const size = Number(header[2])
      texts.set(
        header[1],
        output.subarray(
          lineEnd + 1,
          lineEnd + 1 + size,
        ).toString('utf8'),
      )
      offset = lineEnd + 1 + size + 1
    }
  }

  return trees.map(entries => Object.fromEntries(entries.map(entry => [
    entry.path,
    texts.get(entry.blob) ?? '',
  ])))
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
      targetFiles = {},
      headFiles = {},
    ] = await changelogFiles({
      root,
      commits: [
        target,
        'HEAD',
      ],
    })
    const merged = new Map<number, string>()
    mergeDays({
      log: await git({
        root,
        args: [
          ...MERGE_LOG,
          target,
        ],
      }),
    })
    const coming = changelogOf({
      files: targetFiles,
      merged,
    })
    const have = new Set(changelogOf({
      files: headFiles,
      merged,
    }).items.map(item => item.key))

    return {
      ...coming,
      items: coming.items.filter(item => !have.has(item.key)),
    }
  } catch {
    return undefined
  }
}
