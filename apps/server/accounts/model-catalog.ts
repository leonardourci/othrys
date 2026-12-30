import { join } from 'node:path'
import { readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs'
import { defaultLogin, loginFolder, type Harness } from './dispatch-config.ts'
import { accountsChanged, accountsVersion } from './usage.service.ts'
import { othrysHome } from '#store/storage.ts'
import { TitanError } from '#store/errors.ts'
import { modelIds, modelOption, type HostedSession, type ModelOption, type Provider } from '#agents/provider.ts'
import { modelName, namesOf, optionName, type ModelNames } from '#agents/model-name.ts'
import { harnessValues } from './dispatch-check.ts'
import { HARNESSES, harnessOf, PROVIDERS, providerIdOf, type ProviderId } from '#agents/providers.ts'
import type { Host } from '#workers/hosting/host-types.ts'
import { loadTitan } from '#store/store.ts'
import { titanDir } from '#store/home-migration.ts'
import { accountEnv } from './dispatch.ts'
import { harnessAccount } from './account-choice.ts'
import { titanDispatch } from './titan-dispatch.ts'
import { sessionId } from '#workers/session-attachments.ts'

const modelsPath = () => join(
  othrysHome(),
  'harness-models.json',
)

// "<harness>:<login folder>" -> the harness's model list, shared by every Titan.
function readModels(): Record<string, unknown> {
  try {
    const value = JSON.parse(readFileSync(
      modelsPath(),
      'utf8',
    )) as unknown

    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

const storedOptions = ({ harness }: { harness: Harness }) => Object.keys(readModels())
  .filter(key => key.startsWith(`${harness}:`))
  .flatMap(key => storedModels({ key }) ?? [])

// Every model each harness listed on any login, for warnings about a model no login offers.
export function storedOffers(): Partial<Record<Harness, string[]>> {
  const offers: Partial<Record<Harness, string[]>> = {}

  for (const harness of HARNESSES) {
    const models = storedOptions({ harness })

    if (models.length) {
      offers[harness] = modelIds({ models })
    }
  }

  return offers
}

let shownNames: {
  version: number
  names: ModelNames
} | undefined

// What every model an agent listed is called, shared with the page.
export function modelNames(): ModelNames {
  const version = accountsVersion()

  if (shownNames?.version !== version) {
    shownNames = {
      version,
      names: namesOf({ options: HARNESSES.flatMap(harness => storedOptions({ harness })) }),
    }
  }

  return shownNames.names
}

export const fullModelName = ({ model }: { model?: string }): string => modelName({
  model,
  names: modelNames(),
})

// The model an alias stands for right now, on one login or on any, so a record keeps saying what ran.
export const resolvedModel = ({
  harness,
  folder,
  model,
}: {
  harness: Harness
  folder?: string
  model: string
}): string => modelOption({
  models: folder === undefined ? storedOptions({ harness }) : storedModels({ key: `${harness}:${folder}` }) ?? [],
  model,
})?.resolvedModel ?? model

export function modelEfforts({
  harness,
  model,
}: {
  harness: Harness
  model?: string
}): string[] {
  const option = modelOption({
    models: storedOptions({ harness }),
    model,
  })

  return option?.efforts ?? harnessValues({
    harness,
    setting: 'effort',
  })
}

export const storedLoginModels = ({
  harness,
  folder,
}: {
  harness: Harness
  folder: string
}): string[] => modelIds({ models: storedModels({ key: `${harness}:${folder}` }) ?? [] })

function storedModels({ key }: { key: string }): ModelOption[] | undefined {
  const value = readModels()[key]
  const models = (Array.isArray(value) ? value as Partial<ModelOption>[] : [])
    .filter((model): model is ModelOption => typeof model?.value === 'string' && typeof model.label === 'string')

  return models.length > 0 ? models : undefined
}

// ponytail: read-modify-write without a lock, so two servers storing at once can drop one key; it is read again on the next start.
function storeModels({
  key,
  models,
}: {
  key: string
  models: ModelOption[]
}): void {
  const tmp = `${modelsPath()}.tmp-${process.pid}`

  // The stored list only saves the next read; failing to write it never fails this one.
  try {
    writeFileSync(
      tmp,
      JSON.stringify({
        ...readModels(),
        [key]: models,
      }),
    )
    renameSync(
      tmp,
      modelsPath(),
    )
    accountsChanged()
  } catch {
    rmSync(
      tmp,
      { force: true },
    )
  }
}

type CommandSuggestion = {
  command: string
  description: string
  source: string
  kind: 'command'
}

// The agent commands and model lists the composer and pickers offer, cached per harness, login and folder.
export function createCatalogs({
  titanId,
  providers,
  liveSession,
  closing,
  environment,
  saveCatalog,
}: {
  titanId: string
  providers: Record<ProviderId, Provider>
  liveSession({ key }: { key: string }): HostedSession | undefined
  closing(): boolean
  environment(): NodeJS.ProcessEnv
  saveCatalog({
    card,
    key,
    commands,
  }: {
    card: string
    key: string
    commands: CommandSuggestion[]
  }): Promise<void>
}) {
  const modelCatalogs = new Map<string, Promise<ModelOption[]>>()
  const commandCatalogs = new Map<string, CommandSuggestion[]>()

  const commands: Host['catalogCommands'] = async ({
    card,
    provider = card.agent?.provider ?? 'claude-code',
  }) => {
    const harness = providerIdOf({ harness: harnessOf({ provider }) })
    const cacheKey = JSON.stringify([
      harness,
      card.agent?.loginFolder,
      card.agent?.cwd ?? card.folder,
    ])

    const retained = () => {
      const saved = loadTitan({ titanId }).state.cards[card.id]?.compaction?.catalogs
      const commands = commandCatalogs.get(cacheKey) ?? saved?.[cacheKey] ?? []
      const matches = card.agent?.provider === harness
      const session = matches && card.agent ? sessionId({ agent: card.agent }) : undefined
      const operation = loadTitan({ titanId }).state.cards[card.id]?.compaction?.operations
        .findLast(operation => operation.session === session)
      const unavailable = operation?.state === 'failed' && operation.unsupported ? operation.error : undefined
      const native = commands.some(item => item.command === '/compact') || !providers[harness].compact ? commands : [
        ...commands,
        {
          command: '/compact',
          description: 'Compact the conversation',
          source: 'Agent commands',
          kind: 'command' as const,
        },
      ]

      return native.map(item => item.command === '/compact' && unavailable ? {
        ...item,
        unavailable,
        description: `Unavailable: ${unavailable}`,
      } : item)
    }

    const matchesProvider = card.agent?.provider === harness
    const session = matchesProvider && card.agent ? sessionId({ agent: card.agent }) : undefined
    const running = session ? liveSession({ key: session }) : undefined

    if (!running?.commands) {
      return retained()
    }

    let timer: ReturnType<typeof setTimeout> | undefined

    try {
      const lookup = running.commands().then(async commands => {
        const found = commands.filter(item => item.builtin).map(item => ({
          command: `/${item.name}`,
          description: item.description,
          source: 'Agent commands',
          kind: 'command' as const,
        }))

        if (found.length && !closing()) {
          commandCatalogs.set(
            cacheKey,
            found,
          )
          const saved = loadTitan({ titanId }).state.cards[card.id]?.compaction?.catalogs
          const previous = saved?.[cacheKey]

          if (JSON.stringify(previous) !== JSON.stringify(found)) {
            await saveCatalog({
              card: card.id,
              key: cacheKey,
              commands: found,
            })
          }
        }
      })
      await Promise.race([
        lookup,
        new Promise<void>(resolve => {
          timer = setTimeout(
            resolve,
            100,
          )
        }),
      ])

      return retained()
    } catch {
      // The disk index remains usable when the native command list is unavailable.
      return retained()
    } finally {
      clearTimeout(timer)
    }
  }

  const refreshes = new Map<string, Promise<ModelOption[]>>()

  const models: Host['models'] = async ({
    harness,
    account: selectedAccount,
    refresh,
  }) => {
    const { state } = loadTitan({ titanId })
    const effective = titanDispatch({ state })
    const name = harnessAccount({
      effective,
      harness,
      prefer: selectedAccount,
    })
    const account = name ? effective.accounts[name] : undefined
    const env = accountEnv({
      account,
      env: environment(),
    })

    const login = account ? loginFolder({ account }) : undefined
    const key = `${harness}:${login ?? ''}`
    const provider = providers[providerIdOf({ harness })]
    const cwd = titanDir({ titanId })

    const withFolderDefaults = async ({ models }: { models: ModelOption[] }) => {
      const offered = await provider.defaults({
        cwd,
        env,
        models,
      })

      return offered.map(option => ({
        ...option,
        label: optionName({ option }),
      }))
    }

    const readHarness = () => provider.models({
      cwd,
      env,
    }).then(models => {
      if (!models.length) {
        const { name } = PROVIDERS[harness]
        const folder = login ?? defaultLogin({
          provider: harness,
          env,
        })
        const usual = defaultLogin({
          provider: harness,
          env: {},
        })

        throw new TitanError({
          message: `${name} lists no models in ${folder}. Sign in to ${name} there, or use the folder where ${name} is signed in (by default ${usual}).`,
          code: 'CATALOG_UNAVAILABLE',
        })
      }

      if (JSON.stringify(models) !== JSON.stringify(storedModels({ key }))) {
        storeModels({
          key,
          models,
        })
      }

      return models
    })

    const cacheUnlessFailed = ({ settled }: { settled: Promise<ModelOption[]> }) => {
      modelCatalogs.set(
        key,
        settled,
      )
      void settled.catch(() => {
        if (modelCatalogs.get(key) === settled) {
          modelCatalogs.delete(key)
        }
      })

      return settled
    }

    if (refresh) {
      const running = refreshes.get(key)

      if (running) {
        return running
      }

      const reading = readHarness().then(models => withFolderDefaults({ models }))
        .then(settled => {
          modelCatalogs.set(
            key,
            Promise.resolve(settled),
          )

          return settled
        })
        .finally(() => refreshes.delete(key))
      refreshes.set(
        key,
        reading,
      )

      return reading
    }

    const known = modelCatalogs.get(key)

    if (known) {
      return known
    }

    const stored = storedModels({ key })

    if (!stored) {
      const firstRead = readHarness().then(models => withFolderDefaults({ models }))

      return cacheUnlessFailed({ settled: firstRead })
    }

    const replaceUnlessReadFails = readHarness().then(models => {
      if (JSON.stringify(models) !== JSON.stringify(stored)) {
        void cacheUnlessFailed({ settled: withFolderDefaults({ models }) })
      }
    })
    void replaceUnlessReadFails.catch(() => {})

    return cacheUnlessFailed({ settled: withFolderDefaults({ models: stored }) })
  }

  return {
    commands,
    models,
  }
}
