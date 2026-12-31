import type { Meta } from '#cli/command-meta.ts'
import { defaultTitanSettings, readSettingsFile, updateSettingsFile } from '#settings/file.ts'
import { readSettings } from '#settings/store.ts'

export const computerOn = ({ titanId }: { titanId: string }) =>
  readSettingsFile().document.titans[titanId]?.computer === true

export const computerOnSomewhere = () =>
  Object.values(readSettingsFile().document.titans).some(({ computer }) => computer === true)

// KEEP: The profile of that browser its owner lets agents use, by the folder the browser keeps it in.
export const agentProfiles = () => readSettings().settings.agentProfiles

export const neverOpenEntries = () => readSettings().settings.neverOpen

export const switchComputerUse = ({
  titanId,
  on,
  meta,
}: {
  titanId: string
  on: boolean
  meta: Meta
}) => updateSettingsFile({
  meta,
  update: ({ document }) => {
    document.titans[titanId] ??= defaultTitanSettings()
    document.titans[titanId].computer = on

    return document
  },
})
