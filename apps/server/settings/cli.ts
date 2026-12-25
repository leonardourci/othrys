import { TitanError } from '#store/errors.ts'
import { guard, meta, parse, required, WRITE } from '#core/cli-support.ts'
import { readSettings, saveSettings, settingsReceipt, shownSettings } from './store.ts'
import { DEFAULT_SETTINGS } from './settings.ts'
import { schemaFile } from './schema-file.ts'
import { HELPER_MODELS, type Settings } from './model.ts'
import type { AgentConfig } from '#workers/model.ts'
import { knownHarness } from '#workers/providers.ts'
import { titanConfig } from '#titan/config.ts'
import { loadTitan } from '#core/store.ts'

const USE = 'use settings show, schema or set'

export const settings = guard({
  handler: async ({ args }) => {
    const [
      sub,
      ...rest
    ] = args
    const {
      values,
      titanId,
    } = parse({
      args: rest,
      options: {
        ...WRITE,
        json: { type: 'string' },
      },
      positionals: 0,
    })

    if (sub === 'show') {
      const read = readSettings({ titanId })

      return {
        settings: shownSettings({ settings: read.settings }),
        revision: read.revision,
        ...read.issue ? { issue: read.issue } : {},
        help: ['settings set --json <patch> --if-revision <revision>'],
      }
    }

    if (sub === 'schema') {
      const path = schemaFile()
      const shellPath = `'${path.replaceAll(
        "'",
        "'\\''",
      )}'`

      return {
        schema: path,
        defaults: DEFAULT_SETTINGS,
        help: [
          'The schema describes every key of settings.json: its type, allowed values, default, description, what else it affects and what it requires',
          `Look one up with jq, such as jq '.properties.projects.additionalProperties.properties.merge' ${shellPath}`,
          'settings set --json <patch> --if-revision <revision> changes the global keys and this Titan’s helper and reviewMinutes',
        ],
      }
    }

    if (sub !== 'set') {
      throw new TitanError({
        message: USE,
        code: 'VALIDATION_ERROR',
      })
    }

    let patch: unknown

    try {
      patch = JSON.parse(required({
        value: values.json as string,
        what: '--json',
      }))
    } catch {
      throw new TitanError({
        message: '--json must contain a settings object',
        code: 'VALIDATION_ERROR',
      })
    }

    const change = meta({ values })

    return settingsReceipt({
      saved: await saveSettings({
        titanId,
        patch,
        meta: change,
      }),
    })
  },
})

const HELPER_FLAGS = [
  'helper',
  'helper-model',
  'helper-account',
  'helper-effort',
  'helper-fast',
]

// The titan set flags that write shared settings; any other flag changes this Titan, so the Titan event is committed too.
export const SETTING_FLAGS = [
  'done-after-hours',
  'review-minutes',
  ...HELPER_FLAGS,
]

export function sharedSettingFlags({
  values,
  titanId,
}: {
  values: Record<string, string | boolean | undefined>
  titanId: string
}): Partial<Settings> | undefined {
  const patch: Partial<Settings> = {}
  const done = values['done-after-hours']

  if (done !== undefined) {
    const raw = String(done).trim()
    patch.doneAfterHours = raw === 'off' ? 'off' : Number(raw || Number.NaN)
  }

  if (values['review-minutes'] !== undefined) {
    const raw = String(values['review-minutes']).trim()

    if (!raw) {
      throw new TitanError({
        message: '--review-minutes takes a number of minutes (0 turns repeat rechecks off)',
        code: 'VALIDATION_ERROR',
      })
    }

    patch.reviewMinutes = Number(raw)
  }

  if (HELPER_FLAGS.some(flag => values[flag] !== undefined)) {
    const current = readSettings({ titanId }).settings.helper
    const list = typeof current === 'object' && 'models' in current && values.helper === undefined ? current : undefined

    if (list) {
      const others = HELPER_FLAGS.filter(flag => flag !== 'helper-effort' && values[flag] !== undefined)

      if (others.length) {
        throw new TitanError({
          message: `This Titan’s helper is a list of models, so ${others.map(flag => `--${flag}`).join(' and ')} would replace it`,
          code: 'VALIDATION_ERROR',
          help: ['Name one agent with --helper to replace the list, or change the list in Settings › Models'],
        })
      }

      patch.helper = {
        ...list,
        effort: String(values['helper-effort']),
      }

      return patch
    }

    const agent = typeof current === 'object' && !('models' in current) ? current : undefined
    const harness = values.helper ?? agent?.harness ?? titanConfig({ state: loadTitan({ titanId }).state }).titan.agent?.harness ?? 'claude'
    const helperHarness = knownHarness({ name: harness })

    if (harness === 'off' || harness === 'auto') {
      patch.helper = harness
    } else if (helperHarness) {
      const previous = agent?.harness === helperHarness ? agent : undefined
      const effort = values['helper-effort'] ?? previous?.effort
      const helper: AgentConfig = {
        harness: helperHarness,
        model: String(values['helper-model'] ?? previous?.model ?? HELPER_MODELS[helperHarness]),
      }

      const account = values['helper-account'] ?? previous?.account

      if (account) {
        helper.account = String(account)
      }

      if (effort !== undefined) {
        helper.effort = String(effort)
      }

      const fast = values['helper-fast']

      if (fast !== undefined && fast !== 'on' && fast !== 'off') {
        throw new TitanError({
          message: '--helper-fast takes on or off',
          code: 'VALIDATION_ERROR',
        })
      }

      const fastOn = fast === undefined ? previous?.fast : fast === 'on'

      if (fastOn) {
        helper.fast = true
      }

      patch.helper = helper
    } else {
      throw new TitanError({
        message: '--helper takes auto, claude or codex',
        code: 'VALIDATION_ERROR',
      })
    }
  }

  return Object.keys(patch).length ? patch : undefined
}
