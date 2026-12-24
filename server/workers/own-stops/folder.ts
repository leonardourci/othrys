import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { findProgram } from '#core/find-program.ts'
import { quote } from '#setup/hooks.ts'
import { othrysHome } from '#store/paths.ts'

const EXECUTABLE_MODE = 0o755

const program = join(
  import.meta.dirname,
  `main${extname(import.meta.filename)}`,
)

const ownStop = ({ real }: { real: string }) => `exec ${quote({ value: process.execPath })} ${quote({ value: program })} ${quote({ value: real })} "$@"`

// In a pane the environment may name another agent, so a session started there takes its session's mark.
const markSessions = ({ real }: { real: string }) => `case "\${1-}" in
  new|new-session)
    agent=\${OTHRYS_AGENT-}
    [ -z "\${TMUX-}" ] || agent=$(${quote({ value: real })} display-message -p '#{@othrys-agent}')
    [ -z "$agent" ] || exec ${quote({ value: real })} "$@" \\; set-option @othrys-agent "$agent"
    ;;
  kill-server) ${ownStop({ real })} ;;
esac
exec ${quote({ value: real })} "$@"`

const COMMANDS = {
  pkill: ownStop,
  killall: ownStop,
  tmux: markSessions,
}

// The folder agents have first in PATH, so stopping by name reaches only what the agent started.
export function ownStopsFolder(): string {
  const folder = join(
    othrysHome(),
    'runtime',
    'bin',
  )
  mkdirSync(
    folder,
    { recursive: true },
  )

  for (const [
    name,
    script,
  ] of Object.entries(COMMANDS)) {
    const real = findProgram({
      command: name,
      skip: folder,
    })

    if (!real) {
      continue
    }

    const path = join(
      folder,
      name,
    )
    const text = `#!/bin/sh\n${script({ real })}\n`

    if (existsSync(path) && readFileSync(
      path,
      'utf8',
    ) === text) {
      continue
    }

    writeFileSync(
      `${path}.next`,
      text,
      { mode: EXECUTABLE_MODE },
    )
    renameSync(
      `${path}.next`,
      path,
    )
  }

  return folder
}
