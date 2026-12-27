import { createHash } from 'node:crypto'
import { TitanError } from '#store/errors.ts'
import { githubApi, githubErrorCode } from './api.ts'

const BRANCH_ID_LENGTH = 10
const ALREADY_THERE = 'HTTP_422'

export interface ProposedChange {
  url: string
  number: number
  branch: string
}

const fieldsOf = ({ value }: { value: unknown }) => (value ?? {}) as Record<string, unknown>

const hashOf = ({ text }: { text: string }) => createHash('sha256').update(text)
  .digest('hex')

const contentsRoute = ({
  repo,
  path,
}: {
  repo: string
  path: string
}) => `/repos/${repo}/contents/${path}`

async function fileAt({
  repo,
  path,
  branch,
}: {
  repo: string
  path: string
  branch: string
}): Promise<{
  sha: string
  text: string
}> {
  const route = contentsRoute({
    repo,
    path,
  })
  const {
    sha,
    content,
  } = fieldsOf({
    value: await githubApi({
      args: [`${route}?ref=${encodeURIComponent(branch)}`],
      fresh: true,
    }),
  })

  return {
    sha: String(sha),
    text: Buffer.from(
      String(content),
      'base64',
    ).toString('utf8'),
  }
}

const branchPrefix = ({ topic }: { topic: string }) => `othrys/${topic}-`

export async function openFileChanges({
  repo,
  topic,
}: {
  repo: string
  topic: string
}): Promise<ProposedChange[]> {
  const prefix = branchPrefix({ topic })
  const pulls = await githubApi({
    args: [`/repos/${repo}/pulls?state=open&per_page=100`],
    fresh: true,
  })

  return (Array.isArray(pulls) ? pulls : [])
    .filter(({ head }) => String(head?.ref).startsWith(prefix))
    .map(({
      html_url: url,
      number,
      head,
    }) => ({
      url: String(url),
      number: Number(number),
      branch: String(head.ref),
    }))
}

async function createBranch({
  repo,
  base,
  branch,
}: {
  repo: string
  base: string
  branch: string
}): Promise<void> {
  const { object } = fieldsOf({
    value: await githubApi({
      args: [`/repos/${repo}/git/ref/heads/${base}`],
      fresh: true,
    }),
  })

  try {
    await githubApi({
      args: [
        'POST',
        `/repos/${repo}/git/refs`,
      ],
      body: {
        ref: `refs/heads/${branch}`,
        sha: fieldsOf({ value: object }).sha,
      },
    })
  } catch (error) {
    if (githubErrorCode({ error }) !== ALREADY_THERE) {
      throw error
    }
  }
}

// Changes one file on a branch of its own at GitHub, so no folder on this computer is touched.
export async function proposeFileChange({
  repo,
  path,
  text,
  before,
  topic,
  title,
  body,
}: {
  repo: string
  path: string
  text: string
  before: string
  topic: string
  title: string
  body: string
}): Promise<ProposedChange> {
  const id = hashOf({ text }).slice(
    0,
    BRANCH_ID_LENGTH,
  )
  const branch = `${branchPrefix({ topic })}${id}`
  const open = await openFileChanges({
    repo,
    topic,
  })
  const proposed = open.find(change => change.branch === branch)

  if (proposed) {
    return proposed
  }

  const base = String(fieldsOf({ value: await githubApi({ args: [`/repos/${repo}`] }) }).default_branch)
  const current = await fileAt({
    repo,
    path,
    branch: base,
  })

  if (hashOf({ text: current.text }) !== before) {
    throw new TitanError({
      message: `${path} on GitHub is not the one in this project’s folder. Bring the folder up to date, then change it again.`,
      code: 'CONFLICT',
    })
  }

  await createBranch({
    repo,
    base,
    branch,
  })
  const onBranch = await fileAt({
    repo,
    path,
    branch,
  })

  if (onBranch.text !== text) {
    await githubApi({
      args: [
        'PUT',
        contentsRoute({
          repo,
          path,
        }),
      ],
      body: {
        message: title,
        content: Buffer.from(text).toString('base64'),
        branch,
        sha: onBranch.sha,
      },
    })
  }

  const pull = fieldsOf({
    value: await githubApi({
      args: [
        'POST',
        `/repos/${repo}/pulls`,
      ],
      body: {
        title,
        head: branch,
        base,
        body,
      },
    }),
  })

  return {
    url: String(pull.html_url),
    number: Number(pull.number),
    branch,
  }
}
