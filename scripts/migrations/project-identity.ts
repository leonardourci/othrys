// The project id the old project memory logs were filed under, kept here because only this migration still needs it.
import { createHash } from 'node:crypto'
import { isAbsolute, resolve } from 'node:path'
import { canonical } from '#store/paths.ts'
import { runProcess } from '#app/run-process.ts'

const GIT_TIMEOUT_MS = 5000

const contentHash = ({ text }: { text: string }) => createHash('sha256').update(text)
  .digest('hex')

// Off the event loop: the server answers every other client while git reads a project.
async function git({
  path,
  args,
}: {
  path: string
  args: string[]
}): Promise<string | undefined> {
  const result = await runProcess({
    command: 'git',
    args: [
      '-C',
      path,
      ...args,
    ],
    timeout: GIT_TIMEOUT_MS,
  })

  return result.status === 0 ? result.stdout.trimEnd() : undefined
}

function normalizedRemote({
  remote,
  path,
}: {
  remote: string
  path: string
}): string {
  const scp = remote.match(/^(?:[^@/]+@)?([^/:]+):(.+)$/)
  let value = remote

  if (scp && !remote.includes('://') && !isAbsolute(remote)) {
    value = `ssh://${scp[1]}/${scp[2]}`
  }

  try {
    const url = new URL(value)

    if (url.protocol === 'file:') {
      return `file:${canonical({ path: decodeURIComponent(url.pathname) }) ?? url.pathname}`.replace(
        /\/+$/,
        '',
      )
    }

    return `${url.hostname.toLowerCase()}${url.port ? `:${url.port}` : ''}/${url.pathname.replace(
      /^\/+|\/+$/g,
      '',
    ).replace(
      /\.git$/,
      '',
    )}`
  } catch {
    const local = resolve(
      path,
      remote,
    )

    return `file:${canonical({ path: local }) ?? local}`.replace(
      /\/+$/,
      '',
    )
  }
}

async function projectRemote({ path }: { path: string }): Promise<string | undefined> {
  const names = (await git({
    path,
    args: ['remote'],
  }))?.split('\n')
    .filter(Boolean)
    .sort() ?? []

  return names.includes('origin') ? 'origin' : names[0]
}

export async function projectIdentity({ path }: { path: string }) {
  const name = await projectRemote({ path })
  const remote = name ? await git({
    path,
    args: [
      'remote',
      'get-url',
      name,
    ],
  }) : undefined
  const root = await git({
    path,
    args: [
      'rev-parse',
      '--show-toplevel',
    ],
  }) || path
  const identity = remote ? `remote:${normalizedRemote({
    remote,
    path,
  })}` : `path:${canonical({ path: root }) ?? root}`

  return {
    id: contentHash({ text: identity }),
    identity,
  }
}
