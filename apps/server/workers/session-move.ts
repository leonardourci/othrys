import { cpSync, existsSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import type { AgentRef } from './model.ts'

function claudeSessionFiles({
  folder,
  session,
  transcript,
}: {
  folder: string
  session: string
  transcript: string
}) {
  const files = [
    join(
      dirname(transcript),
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
  ]
  const todos = join(
    folder,
    'todos',
  )

  if (existsSync(todos)) {
    for (const name of readdirSync(todos)) {
      if (name.startsWith(`${session}-`)) {
        files.push(join(
          'todos',
          name,
        ))
      }
    }
  }

  return files
}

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

  if (!path || !statSync(
    path,
    { throwIfNoEntry: false },
  )?.isFile()) {
    return undefined
  }

  const marker = agent.provider === 'codex' || agent.provider === 'pi' ? 'sessions' : 'projects'
  const boundary = path.lastIndexOf(`${sep}${marker}${sep}`)

  if (boundary < 0) {
    return undefined
  }

  const source = path.slice(
    0,
    boundary,
  ) || sep
  const transcript = relative(
    source,
    path,
  )
  const transcriptPath = join(
    folder,
    transcript,
  )

  const moved = {
    ...agent,
    account,
    loginFolder: folder,
    transcriptPath,
  }

  if (path === transcriptPath) {
    return moved
  }

  cpSync(
    path,
    transcriptPath,
  )

  if (agent.provider === 'codex' || agent.provider === 'pi') {
    return moved
  }

  const files = claudeSessionFiles({
    folder: source,
    session: agent.sessionId,
    transcript,
  })

  for (const file of files) {
    const from = join(
      source,
      file,
    )

    if (existsSync(from)) {
      cpSync(
        from,
        join(
          folder,
          file,
        ),
        { recursive: true },
      )
    }
  }

  return moved
}
