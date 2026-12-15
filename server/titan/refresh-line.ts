import { existsSync } from 'node:fs'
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

  return [
    `Refresh: your memory files are listed above and yours is ${memoryPath({ file: titanFile({ titanId }) })}`,
    `the Othrys usage instructions are the ${CLI_SKILL} and ${ORCHESTRATE_SKILL} skills`,
    ...existsSync(chatLog) ? [`the chat log with older conversation is ${chatLog}`] : [],
  ].join('; ') + '. Read them when you need them.'
}
