import { useSyncExternalStore } from 'react'
import { isTitanSettingKey, type PageSettings, type SettingKey, type Settings } from '#settings/model.ts'
import { patchSettings } from '#settings/settings.ts'
import type { Command, Receipt } from '#web-app/connection.ts'
import { createSettingsResource } from '#web-shared/settings-resource.ts'
import { installationScope } from '#web-shared/installation.ts'

interface SharedSettings {
  settings: PageSettings
  revision: number
}

interface SharedSettingsPatch {
  settings: Partial<Settings>
  settingsRevision?: number
  // The Titan whose own helper and recheck interval the patch changes.
  titanId?: string
}

// The settings one Titan runs with: the global ones, with its own helper and recheck interval.
const titanSettings = ({
  settings,
  titanId,
}: {
  settings: PageSettings
  titanId?: string
}): Settings => {
  const {
    titans,
    ...global
  } = settings

  return {
    ...global,
    ...titanId ? titans[titanId] : undefined,
  }
}

const resources = new Map<string, ReturnType<typeof createShared>>()

const applied = ({
  settings,
  patch,
  titanId,
}: {
  settings: PageSettings
  patch: Partial<Settings>
  titanId?: string
}): PageSettings => {
  const next = patchSettings({
    current: titanSettings({
      settings,
      titanId,
    }),
    input: patch,
  })
  const own = Object.keys(patch).some(key => isTitanSettingKey({ key }))

  return {
    ...next,
    helper: settings.helper,
    reviewMinutes: settings.reviewMinutes,
    titans: titanId && own ? {
      ...settings.titans,
      [titanId]: {
        helper: next.helper,
        reviewMinutes: next.reviewMinutes,
      },
    } : settings.titans,
  }
}

function createShared({ scope }: { scope: string }) {
  return createSettingsResource<SharedSettings, SharedSettingsPatch>({
    scope,
    project: ({
      state,
      patch,
    }) => state && {
      ...state,
      revision: patch.settingsRevision ?? state.revision,
      settings: applied({
        settings: state.settings,
        patch: patch.settings,
        titanId: patch.titanId,
      }),
    },
    represented: ({
      state,
      patch,
    }) => {
      const shown = ({ settings }: { settings: PageSettings }) => titanSettings({
        settings,
        titanId: patch.titanId,
      })
      const after = shown({
        settings: applied({
          settings: state.settings,
          patch: patch.settings,
          titanId: patch.titanId,
        }),
      })
      const now = shown({ settings: state.settings })

      return Object.keys(patch.settings).every(key => JSON.stringify(after[key as SettingKey])
        === JSON.stringify(now[key as SettingKey]))
    },
    read: ({ receipt }) => {
      // view set nests the settings receipt under settings when it also saves the Titan's own view.
      const nested = receipt.settings as Receipt | undefined
      const saved = nested?.settings ? nested : receipt

      return saved.settings ? {
        settings: saved.settings as PageSettings,
        revision: saved.revision as number,
      } : undefined
    },
    // A starting server rewrites the settings row at its own revision, so an equal revision replaces what the page holds,
    // such as a cached row an older build wrote.
    newer: ({
      current,
      next,
    }) => next.revision >= current.revision,
  })
}

// Every Titan and tab of one install shares these; the server pushes each change.
export function sharedSettings() {
  const scope = installationScope({ resource: 'settings' })
  let resource = resources.get(scope)

  if (!resource) {
    resource = createShared({ scope })
    resources.set(
      scope,
      resource,
    )
  }

  return resource
}

function useSharedSettingsState(): SharedSettings | undefined {
  const resource = sharedSettings()

  return useSyncExternalStore(
    resource.subscribe,
    resource.snapshot,
  ).view ?? undefined
}

export function useSharedSettings({ titanId }: { titanId?: string } = {}): Settings | undefined {
  const settings = useSharedSettingsState()?.settings

  return settings && titanSettings({
    settings,
    titanId,
  })
}

export function saveSharedSettings({
  command,
  patch,
  view,
  revision: settingsRevision,
  titanId,
}: {
  command: Command
  patch: Partial<Settings>
  titanId?: string
  revision?: number
  view?: {
    patch: Record<string, unknown>
    revision: number
  }
}) {
  const expectedRevision = view ? view.revision : settingsRevision
  const revisionGuard = expectedRevision !== undefined ? [
    '--if-revision',
    String(expectedRevision),
  ] : []

  return sharedSettings().write({
    command,
    name: view ? 'view' : 'settings',
    args: [
      'set',
      '--json',
      JSON.stringify(view?.patch ?? patch),
      ...revisionGuard,
      '--event-id',
      crypto.randomUUID(),
    ],
    patch: {
      settings: patch,
      settingsRevision: view ? undefined : settingsRevision,
      titanId,
    },
    targets: Object.keys(patch),
  })
}
