import { statSync } from 'node:fs'
import { chatDir, chatLogPath } from '#chat/log.ts'
import { memoryPath, titanFile } from '#memory/files.ts'
import { CLI_SKILL, ORCHESTRATE_SKILL } from '#setup/skill-names.ts'

export function refreshLine({ titanId }: { titanId: string }): string {
  const chatLog = chatLogPath({ dir: chatDir({ titanId }) })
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
