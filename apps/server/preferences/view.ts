import { DEFAULT_WORKSPACE, patchWorkspace, workspaceLayout } from './workspace.ts'
import type { TitanState } from '#core/model.ts'
import { TitanError } from '#store/errors.ts'
import type { SavedView, ViewPreferences } from './model.ts'

const DEFAULT_WIDTHS = {
  titan: 520,
  rows: 600,
} as const
// Views saved before the defaults widened carry these as stored defaults; they count as unset.
const LEGACY_DEFAULT_WIDTHS = {
  titan: 360,
} as const

export const DEFAULT_VIEW: ViewPreferences = {
  workspace: DEFAULT_WORKSPACE,
  theme: 'system',
  focusMode: true,
  lastMessageOnCards: true,
  titanWidth: DEFAULT_WIDTHS.titan,
  defaultTitanWidth: DEFAULT_WIDTHS.titan,
  rowsWidth: DEFAULT_WIDTHS.rows,
  fontSize: 14,
  chatFontSize: 16,
  codeFontSize: 13,
  toolDetails: false,
  thinkingDetails: false,
  cardTraceOverrides: {},
}

export const VIEW_SIZE_LIMITS = {
  titanWidth: { min: 240 },
  rowsWidth: { min: 240 },
  fontSize: {
    min: 12,
    max: 20,
  },
  chatFontSize: {
    min: 12,
    max: 22,
  },
  codeFontSize: {
    min: 10,
    max: 20,
  },
} as const

export const clampViewSize = ({
  value,
  min,
  max,
}: {
  value: number
  min: number
  max?: number
}) =>
  Math.round(Math.max(
    min,
    Math.min(
      max ?? Infinity,
      value,
    ),
  ))

const persistedSize = ({
  value,
  fallback,
  min,
  max,
}: {
  value: unknown
  fallback: number
  min: number
  max?: number
}) =>
  typeof value === 'number' && Number.isFinite(value) ? clampViewSize({
    value,
    min,
    max,
  }) : fallback

export function traces({
  view,
  card,
}: {
  view: SavedView
  card: string
}) {
  const overrides = view.cardTraceOverrides[card]
  const tools = overrides?.tools ?? !view.focusMode
  const thinking = overrides?.thinking ?? !view.focusMode

  return {
    tools,
    thinking,
    focus: view.focusMode,
    overrides,
  }
}

const knownViewFields = ({ view }: { view?: Partial<ViewPreferences> }): Partial<ViewPreferences> =>
  Object.fromEntries(Object.entries(view ?? {}).filter(([key]) => Object.hasOwn(
    DEFAULT_VIEW,
    key,
  )))

// Shared settings, when given, win over the Titan's own copy of the same preferences.
export const viewFor = ({
  state,
  settings,
}: {
  state: Pick<TitanState, 'view' | 'config'>
  settings?: Partial<ViewPreferences>
}): ViewPreferences => {
  const own = structuredClone(knownViewFields({ view: state.view }))

  // Only a Titan's own view from older releases can hold their saved default widths; shared values are literal.
  if (own.defaultTitanWidth === LEGACY_DEFAULT_WIDTHS.titan) {
    delete own.defaultTitanWidth
  }

  const view = {
    ...structuredClone(DEFAULT_VIEW),
    ...own,
    ...structuredClone(knownViewFields({ view: settings })),
  }

  return {
    ...view,
    workspace: workspaceLayout({ input: view.workspace }),
    defaultTitanWidth: persistedSize({
      value: view.defaultTitanWidth,
      fallback: DEFAULT_VIEW.defaultTitanWidth,
      ...VIEW_SIZE_LIMITS.titanWidth,
    }),
    fontSize: persistedSize(
      {
        value: view.fontSize,
        fallback: DEFAULT_VIEW.fontSize,
        min: VIEW_SIZE_LIMITS.fontSize.min,
        max: VIEW_SIZE_LIMITS.fontSize.max,
      },
    ),
    chatFontSize: persistedSize(
      {
        value: view.chatFontSize,
        fallback: DEFAULT_VIEW.chatFontSize,
        min: VIEW_SIZE_LIMITS.chatFontSize.min,
        max: VIEW_SIZE_LIMITS.chatFontSize.max,
      },
    ),
    codeFontSize: persistedSize(
      {
        value: view.codeFontSize,
        fallback: DEFAULT_VIEW.codeFontSize,
        min: VIEW_SIZE_LIMITS.codeFontSize.min,
        max: VIEW_SIZE_LIMITS.codeFontSize.max,
      },
    ),
    titanWidth: persistedSize({
      value: own.titanWidth ?? view.defaultTitanWidth,
      fallback: DEFAULT_VIEW.titanWidth,
      min: VIEW_SIZE_LIMITS.titanWidth.min,
    }),
    rowsWidth: persistedSize({
      value: own.rowsWidth,
      fallback: DEFAULT_VIEW.rowsWidth,
      ...VIEW_SIZE_LIMITS.rowsWidth,
    }),
  }
}

const invalid = ({ detail }: { detail: string }): never => {
  throw new TitanError({
    message: `invalid view preference: ${detail}`,
    code: 'VALIDATION_ERROR',
  })
}

const record = ({ value }: { value: unknown }): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
const safeKey = ({ key }: { key: string }) => ![
  '__proto__',
  'prototype',
  'constructor',
].includes(key)

const size = ({
  value,
  min,
  max,
  key,
}: {
  value: unknown
  min: number
  max?: number
  key: string
}) => {
  if (!Number.isInteger(value)
    || (value as number) < min || (value as number) > (max ?? Infinity)) {
    invalid({ detail: key })
  }

  return value as number
}

// A patch merges maps; null removes an individual override. All callers use this validator.
export function patchView({
  state,
  input: rawInput,
  settings,
}: {
  state: TitanState
  input: unknown
  // Shared settings to patch instead of the Titan's own view.
  settings?: Partial<ViewPreferences>
}): ViewPreferences {
  const input = record({ value: rawInput })

  if (!input) {
    return invalid({ detail: 'expected an object' })
  }

  const next = structuredClone(viewFor({
    state,
    settings,
  }))

  for (const [
    key,
    value,
  ] of Object.entries(input).sort((
      [a],
      [b],
    ) => a.localeCompare(b))) {
    switch (key) {
      case 'workspace':
        next.workspace = patchWorkspace({
          current: next.workspace,
          input: value,
        }); break
      case 'theme':
        if (value !== 'light' && value !== 'dark' && value !== 'system') {
          return invalid({ detail: key })
        }

        next.theme = value; break
      case 'fontSize': case 'chatFontSize': case 'codeFontSize':
        next[key] = size({
          value,
          min: VIEW_SIZE_LIMITS[key].min,
          max: VIEW_SIZE_LIMITS[key].max,
          key,
        }); break
      case 'defaultTitanWidth': next.defaultTitanWidth = size({
        value,
        ...VIEW_SIZE_LIMITS.titanWidth,
        key,
      }); break
      case 'titanWidth': next.titanWidth = value === null ? next.defaultTitanWidth : size({
        value,
        ...VIEW_SIZE_LIMITS.titanWidth,
        key,
      }); break
      case 'rowsWidth': next.rowsWidth = value === null ? DEFAULT_VIEW.rowsWidth : size({
        value,
        ...VIEW_SIZE_LIMITS.rowsWidth,
        key,
      }); break
      case 'toolDetails': case 'thinkingDetails': case 'focusMode': case 'lastMessageOnCards':
        if (typeof value !== 'boolean') {
          return invalid({ detail: key })
        }

        next[key] = value; break
      case 'cardTraceOverrides': {
        const map = record({ value })

        if (!map) {
          return invalid({ detail: key })
        }

        for (const [
          id,
          rawOverride,
        ] of Object.entries(map)) {
          if (!safeKey({ key: id }) || !state.cards[id]) {
            return invalid({ detail: id })
          }

          if (rawOverride === null) {
            delete next.cardTraceOverrides[id]; continue
          }

          const override = record({ value: rawOverride })

          if (!override || Object.entries(override).some(([
            k,
            v,
          ]) => ![
            'tools',
            'thinking',
          ].includes(k) || typeof v !== 'boolean')) {
            return invalid({ detail: key })
          }

          next.cardTraceOverrides[id] = {
            ...next.cardTraceOverrides[id],
            ...override,
          }
        }

        break
      }
      default: return invalid({ detail: key })
    }
  }

  return next
}

export function savedView({
  state,
  input,
}: {
  state: TitanState
  input: unknown
}): SavedView {
  const {
    titanWidth,
    rowsWidth,
    ...view
  } = patchView({
    state,
    input,
  })
  const own = {
    ...state.view,
    ...record({ value: input }),
  }

  return {
    ...view,
    ...typeof own.titanWidth === 'number' && { titanWidth },
    ...typeof own.rowsWidth === 'number' && { rowsWidth },
  }
}
