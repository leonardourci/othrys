import { createHash } from 'node:crypto'
import { TitanError } from '#store/errors.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { githubApi, githubErrorCode } from './api.ts'

const BRANCH_ID_LENGTH = 10
const ALREADY_THERE = 'VALIDATION_ERROR'
const MISSING = 'NOT_FOUND'

interface PullRequest {
  url: string
  number: number
  branch: string
}

interface FileText {
  text: string
  sha256: string
}

export type WaitingChange = PullRequest & FileText

export type ProposedChange = WaitingChange & {
  original: string
  lines: string
}

const fieldsOf = ({ value }: { value: unknown }) => (value ?? {}) as Record<string, unknown>

const hashOf = ({ text }: { text: string }) => createHash('sha256').update(text)
  .digest('hex')

const pullRequestOf = ({ value }: { value: unknown }): PullRequest => {
  const {
    html_url: url,
    number,
    head,
  } = fieldsOf({ value })

  return {
    url: String(url),
    number: Number(number),
    branch: String(fieldsOf({ value: head }).ref),
  }
}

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
}): Promise<FileText & { sha: string }> {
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

  const text = Buffer.from(
    String(content),
    'base64',
  ).toString('utf8')

  return {
    sha: String(sha),
    text,
    sha256: hashOf({ text }),
  }
}

const branchPrefix = ({ topic }: { topic: string }) => `othrys/${topic}-`

async function fileOnBase({
  base,
  ...file
}: {
  repo: string
  path: string
  base: string
}) {
  try {
    return await fileAt({
      ...file,
      branch: base,
    })
  } catch (error) {
    if (githubErrorCode({ error }) === MISSING) {
      throw new TitanError({
        message: `${file.path} is not on the branch ${base} of ${file.repo} yet. Push it there first, then change it.`,
        code: 'CONFLICT',
      })
    }

    throw error
  }
}

async function openPullRequest({
  repo,
  topic,
}: {
  repo: string
  topic: string
}): Promise<PullRequest | undefined> {
  const prefix = branchPrefix({ topic })
  const pulls = await githubApi({
    args: [`/repos/${repo}/pulls?state=open&per_page=100`],
    fresh: true,
  })
  // KEEP: anybody may open a pull request from a fork with a branch of the same name.
  const own = (Array.isArray(pulls) ? pulls : []).find(({ head }) =>
    String(head?.ref).startsWith(prefix)
    && String(head.repo?.full_name).toLowerCase() === repo.toLowerCase())

  return own && pullRequestOf({ value: own })
}

export async function waitingFileChange({
  repo,
  path,
  topic,
}: {
  repo: string
  path: string
  topic: string
}): Promise<WaitingChange | undefined> {
  const pull = await openPullRequest({
    repo,
    topic,
  })

  if (!pull) {
    return undefined
  }

  const {
    text,
    sha256,
  } = await fileAt({
    repo,
    path,
    branch: pull.branch,
  })

  return {
    ...pull,
    text,
    sha256,
  }
}

async function createBranch({
  repo,
  base,
  topic,
  text,
}: {
  repo: string
  base: string
  topic: string
  text: string
}): Promise<string> {
  const { object } = fieldsOf({
    value: await githubApi({
      args: [`/repos/${repo}/git/ref/heads/${base}`],
      fresh: true,
    }),
  })
  const { sha } = fieldsOf({ value: object })
  const id = hashOf({ text: `${sha}\n${text}` }).slice(
    0,
    BRANCH_ID_LENGTH,
  )
  const branch = `${branchPrefix({ topic })}${id}`

  try {
    await githubApi({
      args: [
        'POST',
        `/repos/${repo}/git/refs`,
      ],
      body: {
        ref: `refs/heads/${branch}`,
        sha,
      },
    })
  } catch (error) {
    if (githubErrorCode({ error }) !== ALREADY_THERE) {
      throw error
    }
  }

  return branch
}

async function changedLines({
  repo,
  path,
  base,
  branch,
}: {
  repo: string
  path: string
  base: string
  branch: string
}): Promise<string> {
  try {
    const { files } = fieldsOf({
      value: await githubApi({
        args: [`/repos/${repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(branch)}`],
        fresh: true,
      }),
    })
    const file = (Array.isArray(files) ? files : []).find(({ filename }) => filename === path)

    return String(file?.patch ?? '')
  } catch (error) {
    // KEEP: the pull request is open by now, and it says the same.
    log({
      level: 'warn',
      operation: 'github.compare',
      error,
    })

    return ''
  }
}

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
  const base = String(fieldsOf({ value: await githubApi({ args: [`/repos/${repo}`] }) }).default_branch)
  const [
    onBase,
    open,
  ] = await Promise.all([
    fileOnBase({
      repo,
      path,
      base,
    }),
    openPullRequest({
      repo,
      topic,
    }),
  ])
  const current = open ? await fileAt({
    repo,
    path,
    branch: open.branch,
  }) : onBase

  if (current.text !== text && current.sha256 !== before) {
    throw new TitanError({
      message: open
        ? `${path} changed in pull request #${open.number} since you opened it. Open the project again, then change it.`
        : `${path} on GitHub is not the one in this project’s folder. Bring the folder up to date, then change it again.`,
      code: 'CONFLICT',
    })
  }

  if (!open && current.text === text) {
    throw new TitanError({
      message: `GitHub already has ${path} like this. Bring the project’s folder up to date to see it here.`,
      code: 'CONFLICT',
    })
  }

  const branch = open?.branch ?? await createBranch({
    repo,
    base,
    topic,
    text,
  })
  const onBranch = open ? current : await fileAt({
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

  const pull = open ?? pullRequestOf({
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
    ...pull,
    text,
    sha256: hashOf({ text }),
    original: onBase.text,
    lines: await changedLines({
      repo,
      path,
      base,
      branch,
    }),
  }
}
