import { statSync } from 'node:fs'
import { join } from 'node:path'
import { titanDir } from '#core/home-migration.ts'
import { memoryPath, titanFile } from '#memory/files.ts'
import { CLI_SKILL, ORCHESTRATE_SKILL } from '#setup/skill-names.ts'

export function refreshLine({ titanId }: { titanId: string }): string {
  const chatLog = join(
    titanDir({ titanId }),
    'chat',
    'chat.log',
  )

  const memory = memoryPath({ file: titanFile({ titanId }) })
  const pointers = [
    `Refresh: your memory file is ${memory}`,
    `For Othrys commands, see the ${CLI_SKILL} and ${ORCHESTRATE_SKILL} skills`,
  ]

  const log = statSync(
    chatLog,
    { throwIfNoEntry: false },
  )

  if (log?.isFile()) {
    pointers.push(`Older messages are in ${chatLog}`)
  }

  return pointers.join('. ') + '.'
}
