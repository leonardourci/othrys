import { readFileSync, writeFileSync } from 'node:fs'
import { settingsPath } from '#settings/file.ts'

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- settings.json as a person edits it.
export type Edited = Record<string, any>

export const savedSettings = (): Edited => JSON.parse(readFileSync(
  settingsPath(),
  'utf8',
)) as Edited

// Edits settings.json by hand, as the owner or an agent does with a text editor.
export const editSettings = ({ change }: { change({ document }: { document: Edited }): void }) => {
  const document = savedSettings()
  change({ document })
  writeFileSync(
    settingsPath(),
    JSON.stringify(
      document,
      null,
      2,
    ),
  )
}
