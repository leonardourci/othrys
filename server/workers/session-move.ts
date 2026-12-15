import { cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import type { AgentRef } from './model.ts'

// The folder a session's transcript lives under, found from the transcript's own path.
const loginFolderOf = ({
  path,
  marker,
}: {
  path: string
  marker: string
}) => {
  const at = path.lastIndexOf(`${sep}${marker}${sep}`)

  return at < 0 ? undefined : path.slice(
    0,
    at,
  )
}

function copyEntry({
  from,
  to,
}: {
  from: string
  to: string
}) {
  mkdirSync(
    dirname(to),
    { recursive: true },
  )
  cpSync(
    from,
    to,
    { recursive: true },
  )
}

// Claude keeps a session's transcript, its subagent and tool-result folder, file history, environment and todos in its config folder.
function claudeBundle({
  from,
  session,
  path,
}: {
  from: string
  session: string
  path: string
}) {
  const project = relative(
    from,
    dirname(path),
  )
  const todos = existsSync(join(
    from,
    'todos',
  )) ? readdirSync(join(
      from,
      'todos',
    )).filter(name => name.startsWith(`${session}-`))
      .map(name => join(
        'todos',
        name,
      )) : []

  return [
    join(
      project,
      `${session}.jsonl`,
    ),
    join(
      project,
      session,
    ),
    join(
      'file-history',
      session,
    ),
    join(
      'session-env',
      session,
    ),
    ...todos,
  ]
}

// Copies a session's native data from the login folder it ran under to another account's folder and returns the agent reference that resumes it there; nothing is read back through the shared conversation format. Returns nothing when the data cannot be found, so the caller starts a fresh session.
export function moveNativeSession({
  agent,
  account,
  folder,
}: {
  agent: AgentRef
  account: string
  folder: string
}): AgentRef | undefined {
  const path = agent.transcriptPath

  if (!path || !existsSync(path)) {
    return undefined
  }

  const claude = agent.provider !== 'codex'
  const from = loginFolderOf({
    path,
    marker: claude ? 'projects' : 'sessions',
  })

  if (!from) {
    return undefined
  }

  const files = claude ? claudeBundle({
    from,
    session: agent.sessionId,
    path,
  }) : [
    relative(
      from,
      path,
    ),
  ]

  for (const file of files) {
    if (existsSync(join(
      from,
      file,
    ))) {
      copyEntry({
        from: join(
          from,
          file,
        ),
        to: join(
          folder,
          file,
        ),
      })
    }
  }

  return {
    ...agent,
    account,
    loginFolder: folder,
    transcriptPath: join(
      folder,
      relative(
        from,
        path,
      ),
    ),
  }
}
