import { createHash } from 'node:crypto'
import { TitanError } from '#store/errors.ts'
import { githubApi, githubErrorCode } from './api.ts'

const BRANCH_ID_LENGTH = 10
const ALREADY_THERE = 'HTTP_422'

interface ProposedChange {
  url: string
  number: number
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

async function openPullRequest({
  repo,
  branch,
}: {
  repo: string
  branch: string
}): Promise<ProposedChange | undefined> {
  const [owner] = repo.split('/')
  const found = await githubApi({
    args: [`/repos/${repo}/pulls?state=open&head=${owner}:${encodeURIComponent(branch)}`],
    fresh: true,
  })
  const [pull] = Array.isArray(found) ? found : []

  return pull && {
    url: String(pull.html_url),
    number: Number(pull.number),
  }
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
  const branch = `othrys/${topic}-${id}`
  const proposed = await openPullRequest({
    repo,
    branch,
  })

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
  }
}
