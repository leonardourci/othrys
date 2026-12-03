import { TITAN_SETTING_KEYS } from '#settings/model.ts'
import { isDeepStrictEqual } from 'node:util'
import type { TitanState } from '#app/model.ts'
import type { Meta } from '#app/command-meta.ts'
import type { Output } from '#app/cli-support.ts'
import { viewFor } from '#preferences/view.ts'
import { TitanError } from '#store/errors.ts'
import { withAsyncRegistryLock } from '#store/storage.ts'
import { SETTING_KEYS, type PageSettings, type Settings } from './model.ts'
import { patchSettings, pickView } from './settings.ts'
import { effectiveDispatch, lockedDocument } from '#workers/dispatch-config.ts'
import { harnessAccount } from '#workers/account-choice.ts'
import { settingsNotice } from '#titan/settings-notice.ts'
import { readSettingsFile, titanDefaults, updateSettingsFile, type SettingsDocument } from './file.ts'

export interface SettingsRead {
  settings: Settings
  revision: number
  // Why settings.json is not what is in use.
  issue?: string
}

const titanKey = ({ key }: { key: string }) =>
  (TITAN_SETTING_KEYS as readonly string[]).includes(key)

const merged = ({
  document,
  titanId,
}: {
  document: SettingsDocument
  titanId?: string
}): Settings => {
  const own = {
    ...titanDefaults(),
    ...titanId ? document.titans[titanId] : undefined,
  }

  return structuredClone({
    ...document.global,
    helper: own.helper,
    reviewMinutes: own.reviewMinutes,
  })
}

// The settings one Titan runs with: every global key, and its own helper and recheck interval.
export function readSettings({ titanId }: { titanId?: string } = {}): SettingsRead {
  const {
    document,
    revision,
    issue,
  } = readSettingsFile()

  return {
    settings: merged({
      document,
      titanId,
    }),
    revision,
    ...issue ? { issue } : {},
  }
}

// A helper account the patch changes must be registered for the helper's harness.
function checkHelperAccount({
  current,
  after,
  document,
}: {
  current: Settings
  after: Settings
  document(): unknown
}): void {
  const helper = after.helper
  const changed = !isDeepStrictEqual(
    current.helper,
    helper,
  )

  if (!changed || typeof helper !== 'object' || !helper.account) {
    return
  }

  // Refuses an account not registered for this harness.
  harnessAccount({
    effective: effectiveDispatch({ document: document() }),
    harness: helper.harness,
    prefer: helper.account,
  })
}

export type SettingsSave = {
  settings: Settings
  revision: number
} & ({
  skipped: 'duplicate' | 'unchanged'
} | {
  changed: Partial<Settings>
})

// Event ids this process already applied, so a resent command answers the same without changing settings again.
const appliedIds = new Map<string, string[]>()

export async function saveSettings({
  patch,
  meta,
  beforeSave,
  titanId,
  notice = true,
}: {
  patch: unknown
  meta: Meta
  // Off when the command's own receipt already tells Titan's chat.
  notice?: boolean
  // Runs inside the settings lock once the patch is valid or a repeat, before it is written, so a combined command changes its Titan only when the settings write goes ahead.
  beforeSave?(): void | Promise<void>
  titanId: string
}): Promise<SettingsSave> {
  return withAsyncRegistryLock({
    fn: async () => {
      const current = readSettings({ titanId })
      const seen = meta.id === undefined ? undefined : appliedIds.get(meta.id)

      if (seen) {
        await beforeSave?.()

        if (notice && seen.length) {
          await settingsNotice({
            titanId,
            meta,
            changeId: `shared:${meta.id}`,
            text: `Changed settings: ${seen.join(', ')}`,
          })
        }

        return {
          skipped: 'duplicate' as const,
          settings: current.settings,
          revision: current.revision,
        }
      }

      if (meta.ifRevision !== undefined && meta.ifRevision !== current.revision) {
        throw new TitanError({
          message: 'settings changed; reload and retry',
          code: 'REVISION_CONFLICT',
        })
      }

      const after = patchSettings({
        current: current.settings,
        input: patch,
      })

      checkHelperAccount({
        current: current.settings,
        after,
        document: lockedDocument,
      })

      await beforeSave?.()
      const keys = SETTING_KEYS.filter(key => !isDeepStrictEqual(
        after[key],
        current.settings[key],
      ))

      if (meta.id) {
        appliedIds.set(
          meta.id,
          keys,
        )
      }

      if (!keys.length) {
        return {
          skipped: 'unchanged' as const,
          settings: current.settings,
          revision: current.revision,
        }
      }

      const saved = updateSettingsFile({
        meta,
        update: ({ document }) => {
          for (const key of keys) {
            if (titanKey({ key })) {
              document.titans[titanId] = {
                ...titanDefaults(),
                ...document.titans[titanId],
                [key]: after[key],
              }
            } else {
              Object.assign(
                document.global,
                { [key]: after[key] },
              )
            }
          }

          return document
        },
      })

      if (notice) {
        await settingsNotice({
          titanId,
          meta,
          changeId: `shared:${meta.id ?? saved.changed.join(',')}`,
          text: `Changed settings: ${keys.join(', ')}`,
        })
      }

      return {
        changed: Object.fromEntries(keys.map(key => [
          key,
          after[key],
        ])),
        settings: after,
        revision: readSettingsFile().revision,
      }
    },
  })
}

// What every page of the install shows: the global settings, and each Titan's own beside them.
export function pageSettings(): PageSettings {
  const { document } = readSettingsFile()

  return {
    ...merged({ document }),
    titans: Object.fromEntries(Object.entries(document.titans).map(([
      id,
      titan,
    ]) => [
      id,
      {
        helper: structuredClone(titan.helper),
        reviewMinutes: titan.reviewMinutes,
      },
    ])),
  }
}

export const shownSettings = ({ settings }: { settings: Settings }): Settings => ({ ...settings })

// A command that also writes a Titan checks its settings part first and saves it only once that write succeeds.
export function checkSettings({
  patch,
  titanId,
}: {
  patch: unknown
  titanId: string
}): void {
  const current = readSettings({ titanId }).settings
  const after = patchSettings({
    current,
    input: patch,
  })

  checkHelperAccount({
    current,
    after,
    document: lockedDocument,
  })
}

// The receipt carries what every page shows, so the page that saved takes it as it is.
export function settingsReceipt({ saved }: { saved: SettingsSave }): Output {
  const settings = pageSettings()

  if ('skipped' in saved) {
    return {
      event: `none: ${saved.skipped}`,
      settings,
      revision: saved.revision,
    }
  }

  return {
    changed: { ...saved.changed },
    settings,
    revision: saved.revision,
  }
}

// A caller about to take a Titan writer passes settings it read first, so the settings lock is never taken inside it.
export function effectiveView({
  state,
  settings = readSettings().settings,
}: {
  state: Pick<TitanState, 'view' | 'config'>
  settings?: Settings
}) {
  return viewFor({
    state,
    settings: pickView({ view: settings }),
  })
}
