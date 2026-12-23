import { ghAxiErrorCode, githubApi, pullRequestDetails, pullRequestRef } from '#integrations/github/pull-request.ts'
import { noteFile, noteName, NOTES_FOLDER, todayUtc } from './notes.ts'

export interface DatedNote {
  commit: string
  moved: {
    from: string
    to: string
  }[]
}

const NOTE_MODE = '100644'

// The pull request's notes, or none when its head has no notes folder.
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
    if (ghAxiErrorCode({ error }) === 'NOT_FOUND') {
      return []
    }

    throw error
  }
}

// Moves the pull request's changelog notes to the given day in one commit on its head branch, through
// the GitHub API so no checkout is needed. Returns nothing when no note of the pull request needs it.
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

  const moved = (await notesAt({
    repo: pr.repo,
    head: details.head,
  })).flatMap(({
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

  // A fork's branch, and the tree and commit for it, live in the fork.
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
