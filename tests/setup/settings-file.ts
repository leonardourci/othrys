import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { settingsPath, type SettingsDocument } from '#settings/file.ts'

type SavedSettings = SettingsDocument & Required<Pick<SettingsDocument, 'dispatch' | 'accounts'>> & { $schema: string }
type EditedSettings = Omit<SavedSettings, 'global'> & {
  global: Omit<SavedSettings['global'], 'theme'> & { theme: string }
}

export const savedSettings = (): SavedSettings => JSON.parse(readFileSync(
  settingsPath(),
  'utf8',
)) as SavedSettings

export const editSettings = ({
  change,
}: {
  change({ document }: { document: EditedSettings }): void
}) => {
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

// One polis for every Titan and folder; without accounts, no polis limits anything.
export const limitAccounts = ({ accounts }: { accounts?: string[] }) => editSettings({
  change: ({ document }) => {
    if (accounts) {
      document.poleis = {
        shared: {
          folders: [],
          accounts,
        },
      }
    } else {
      delete document.poleis
    }
  },
})

export const columnOf = ({ path }: { path: string }) => {
  const repo = realpathSync(path)

  return Object.entries(savedSettings().projects).find(([
    , project,
  ]) => project.repo === repo)?.[0]
}
