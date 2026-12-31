import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { TitanState } from '#store/model.ts'
import type { Meta } from '#cli/command-meta.ts'
import { inform } from '#cli/command-notices.ts'
import type { Output } from '#cli/cli-support.ts'
import { viewFor } from '#preferences/view.ts'
import { TitanError } from '#store/errors.ts'
import { withAsyncRegistryLock } from '#store/storage.ts'
import { isTitanSettingKey, SETTING_KEYS, type PageSettings, type Settings } from './model.ts'
import { pickView } from './settings.ts'
import { patchSettings } from './patch.ts'
import { effectiveDispatch, lockedDocument } from '#accounts/dispatch-config.ts'
import { harnessAccount } from '#accounts/account-choice.ts'
import { knownEfforts } from '#accounts/dispatch-check.ts'
import { settingsNotice } from '#titan/settings-notice.ts'
import { defaultTitanSettings, readSettingsFile, updateSettingsFile, type SettingsDocument } from './file.ts'
import { shortHome } from '#store/paths.ts'

export interface SettingsRead {
  settings: Settings
  revision: number
  issue?: string
}

const merged = ({
  document,
  titanId,
}: {
  document: SettingsDocument
  titanId?: string
}): Settings => {
  const own = {
    ...defaultTitanSettings(),
    ...titanId ? document.titans[titanId] : undefined,
  }

  return structuredClone({
    ...document.global,
    helper: own.helper,
    helperTurnMinutes: own.helperTurnMinutes,
    reviewMinutes: own.reviewMinutes,
  })
}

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

function checkHelper({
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

  if (!changed || typeof helper !== 'object') {
    return
  }

  const known = knownEfforts()

  if ('models' in helper && !known.includes(helper.effort)) {
    throw new TitanError({
      message: `helper needs an effort for all its models, one of ${known.join(', ')}`,
      code: 'VALIDATION_ERROR',
    })
  }

  if ('models' in helper && !helper.models.length) {
    throw new TitanError({
      message: 'helper.models: takes at least 1 item',
      code: 'VALIDATION_ERROR',
    })
  }

  const effective = effectiveDispatch({ document: document() })

  for (const model of 'models' in helper ? helper.models : [helper]) {
    if (model.account) {
      harnessAccount({
        effective,
        harness: model.harness,
        prefer: model.account,
      })
    }
  }
}

export type SettingsSave = {
  settings: Settings
  revision: number
} & ({
  skipped: 'duplicate' | 'unchanged'
} | {
  changed: Partial<Settings>
})

const appliedIds = new Map<string, string[]>()

export async function saveSettings({
  patch,
  meta,
  beforeSave,
  revealTitan = false,
  titanId,
  notice = true,
}: {
  patch: unknown
  meta: Meta
  notice?: boolean
  beforeSave?(): void | Promise<void>
  revealTitan?: boolean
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
        input: revealTitan
          ? { hiddenTitans: current.settings.hiddenTitans.filter(id => id !== titanId) }
          : patch,
      })

      checkHelper({
        current: current.settings,
        after,
        document: lockedDocument,
      })

      await beforeSave?.()
      const keys = SETTING_KEYS.filter(key => !isDeepStrictEqual(
        after[key],
        current.settings[key],
      ))

      if (!keys.length) {
        if (meta.id) {
          appliedIds.set(
            meta.id,
            keys,
          )
        }

        return {
          skipped: 'unchanged' as const,
          settings: current.settings,
          revision: current.revision,
        }
      }

      updateSettingsFile({
        meta,
        ifRevision: current.revision,
        update: ({ document }) => {
          for (const key of keys) {
            if (isTitanSettingKey({ key })) {
              document.titans[titanId] = {
                ...defaultTitanSettings(),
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

      if (keys.includes('helper') && readSettingsFile().document.dispatch?.helper !== undefined) {
        inform({
          reason: 'dispatch.helper in settings.json is the routine helper of every Titan, so this Titan’s own helper does not run',
          clear: 'Change dispatch.helper, or remove it to run each Titan’s own helper',
        })
      }

      if (meta.id) {
        appliedIds.set(
          meta.id,
          keys,
        )
      }

      if (notice) {
        await settingsNotice({
          titanId,
          meta,
          changeId: `shared:${meta.id ?? randomUUID()}`,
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
        helperTurnMinutes: titan.helperTurnMinutes,
        reviewMinutes: titan.reviewMinutes,
        folders: [...titan.folders ?? []],
        ...titan.accounts ? { accounts: [...titan.accounts] } : {},
        computer: titan.computer === true,
      },
    ])),
    projects: Object.fromEntries(Object.entries(document.projects).map(([
      name,
      {
        repo,
        install,
      },
    ]) => [
      name,
      {
        folder: repo && shortHome({ path: repo }),
        install,
      },
    ])),
  }
}

export const shownSettings = ({ settings }: { settings: Settings }): Settings => ({ ...settings })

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

  checkHelper({
    current,
    after,
    document: lockedDocument,
  })
}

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

export const titanHidden = ({ titanId }: { titanId: string }) =>
  readSettings().settings.hiddenTitans.includes(titanId)

export const showTitan = ({
  titanId,
  meta,
}: {
  titanId: string
  meta: Meta
}) => saveSettings({
  titanId,
  meta,
  notice: false,
  patch: {},
  revealTitan: true,
})
