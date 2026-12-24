import { githubErrorCode, githubApi } from '#integrations/github/api.ts'
import { pullRequestDetails, pullRequestRef } from '#integrations/github/pull-request.ts'
import { noteFile, noteName, NOTES_FOLDER, todayUtc } from './notes.ts'

export interface DatedNote {
  commit: string
  moved: {
    from: string
    to: string
  }[]
}

const NOTE_MODE = '100644'

async function notesAt({
  repo,
  head,
}: {
  repo: string
  head: string
}): Promise<{
  name: string
  sha: string
}[]> {
  try {
    return await githubApi({ args: [`/repos/${repo}/contents/${NOTES_FOLDER}?ref=${head}`] }) as {
      name: string
      sha: string
    }[]
  } catch (error) {
    if (githubErrorCode({ error }) === 'NOT_FOUND') {
      return []
    }

    throw error
  }
}

export async function dateMergeNote({
  url,
  today = todayUtc(),
}: {
  url: string
  today?: string
}): Promise<DatedNote | undefined> {
  const pr = pullRequestRef({ url })

  if (!pr) {
    throw new Error(`not a GitHub pull request: ${url}`)
  }

  const details = await pullRequestDetails({ url })

  if (!details.open) {
    return undefined
  }

  const notes = await notesAt({
    repo: details.headRepo ?? pr.repo,
    head: details.head,
  })
  const moved = notes.flatMap(({
    name,
    sha,
  }) => {
    const note = noteName({ file: name })

    if (note?.pr !== Number(pr.number) || note.date === today) {
      return []
    }

    return [
      {
        from: `${NOTES_FOLDER}/${name}`,
        to: `${NOTES_FOLDER}/${noteFile({
          ...note,
          date: today,
        })}`,
        sha,
      },
    ]
  })

  if (!moved.length) {
    return undefined
  }

  const existingPaths = new Set(notes.map(({ name }) => `${NOTES_FOLDER}/${name}`))
  const destinations = new Set<string>()

  for (const note of moved) {
    if (existingPaths.has(note.to) || destinations.has(note.to)) {
      throw new Error(`${note.to} already exists; refusing to overwrite it`)
    }

    destinations.add(note.to)
  }

  const repo = details.headRepo

  if (!repo || !details.branch) {
    throw new Error('the head branch is gone')
  }

  const head = await githubApi({ args: [`/repos/${repo}/git/commits/${details.head}`] }) as { tree: { sha: string } }
  const tree = await githubApi({
    args: [
      'POST',
      `/repos/${repo}/git/trees`,
    ],
    body: {
      base_tree: head.tree.sha,
      tree: moved.flatMap(note => [
        {
          path: note.to,
          mode: NOTE_MODE,
          type: 'blob',
          sha: note.sha,
        },
        {
          path: note.from,
          mode: NOTE_MODE,
          type: 'blob',
          sha: null,
        },
      ]),
    },
  }) as { sha: string }
  const commit = await githubApi({
    args: [
      'POST',
      `/repos/${repo}/git/commits`,
    ],
    body: {
      message: `docs(changelog): date the note for #${pr.number} to its merge day`,
      tree: tree.sha,
      parents: [details.head],
    },
  }) as { sha: string }
  await githubApi({
    args: [
      'PATCH',
      `/repos/${repo}/git/refs/heads/${details.branch}`,
    ],
    body: {
      sha: commit.sha,
      force: false,
    },
  })

  return {
    commit: commit.sha,
    moved: moved.map(({
      from,
      to,
    }) => ({
      from,
      to,
    })),
  }
}
