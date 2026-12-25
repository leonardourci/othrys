import { accountsChanged, lastReading, readAccount, readAccountModels, USAGE_MS, type EffectiveQuota, type ModelQuota, type QuotaWindow } from '#usage/usage.service.ts'
import { log } from '#core/diagnostics.ts'
import { HARNESSES, knownHarness } from './providers.ts'
import { isDeepStrictEqual } from 'node:util'
import { existsSync } from 'node:fs'
import type { PlanWindow } from './provider.ts'
import { TitanError } from '#store/errors.ts'
import type { DispatchRecord, StartOverride } from './model.ts'
import { inPolis, onlyAccountOf, outsidePolis, requireInPolis, type PolisLimit } from '#poleis/poleis.service.ts'
import { accountOut } from './account-waits.ts'
import { accountLabel, harnessAccounts } from './account-choice.ts'
import { agentsOnAccounts, roomPerAgent, sparesRoom, startChosen, tightestRoom, type Room } from './account-room.ts'
import { effortProblem, fallbackAccount, fitEffort, offered, ONE_MILLION } from './dispatch-check.ts'
import { LEVELS, LEVELS_COMMAND, levelSetting, orderedModels, requireLevel, type LevelName } from './levels.ts'
import { modelEfforts } from './model-catalog.ts'
import { windowWords } from './quota-state.ts'
import { keepReading, keptReading } from './quota-store.ts'
import { candidates as parseCandidates, defaultLogin, effectiveDispatch, isDefaultLogin, loginFolder, loginVariable, type Account, type Candidate, type EffectiveDispatch, type Harness, type Level, type TitanDispatch } from './dispatch-config.ts'

export interface QuotaReading {
  auth: 'usable' | 'signed-out' | 'unknown'
  models?: ModelQuota[]
  effective?: EffectiveQuota
  windows?: QuotaWindow[]
  lastGoodReadAt?: string
}
type ReadQuota = ({
  name,
  account,
}: {
  name: string
  account: Account
}) => QuotaReading | Promise<QuotaReading>
export type Override = StartOverride
export const OVERRIDE_FIELDS: readonly (keyof Override)[] = [
  'account',
  'model',
  'effort',
  'fast',
]
type Skipped = DispatchRecord['skipped'][number]
export interface DispatchChoice {
  rule: string
  level?: string
  skipped?: Skipped[]
  ownerQuote?: string
  lastGood?: DispatchRecord['lastGood']
  candidate: Candidate
  override?: Override
  ownerOverride?: true
  polis: string
  once?: true
  account: string
  provider: Harness
  folder: string
  reason: string
  warnings?: string[]
}

export const AUTH_ENV = /^(ANTHROPIC_|CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CONFIG_DIR$|OPENAI_|CODEX_HOME$|CODEX_API_KEY$|PI_CODING_AGENT_DIR$|OTHRYS_AGENT_HOME$)/

export function accountEnv({
  account,
  env,
}: {
  account: Account | undefined
  env: NodeJS.ProcessEnv
}): NodeJS.ProcessEnv {
  return account ? accountEnvironment({
    account,
    env,
  }) : env
}

export function accountEnvironment({
  account,
  env = process.env,
}: {
  account: Account
  env?: NodeJS.ProcessEnv
}): NodeJS.ProcessEnv {
  const { provider } = account
  const variable = loginVariable({ provider })

  if (provider === 'agent') {
    return {
      ...env,
      [variable]: loginFolder({ account }),
    }
  }

  if (isDefaultLogin({
    account,
    env,
  })) {
    return env
  }

  return {
    ...Object.fromEntries(Object.entries(env).filter(([key]) => !AUTH_ENV.test(key))),
    [variable]: loginFolder({ account }),
  }
}

const MINUTE_MS = 60_000
const MINUTES_PER_HOUR = 60

export async function readQuota({ account }: { account: Account }): Promise<QuotaReading> {
  if (account.provider === 'agent') {
    return { auth: 'usable' }
  }

  if (!existsSync(loginFolder({ account }))) {
    return { auth: 'signed-out' }
  }

  const reading = await readAccount({
    account,
    maxAgeMs: 0,
  })
  const quota: QuotaReading = {
    auth: reading.auth,
    effective: reading.effective,
    windows: reading.windows,
  }

  if (Date.parse(reading.retryAfter ?? '') > Date.now()) {
    if (!reading.failed && (reading.windows.length || reading.effective)) {
      quota.lastGoodReadAt = new Date(reading.readAt).toISOString()
    }

    return quota
  }

  if (quota.auth === 'signed-out') {
    return quota
  }

  const models = await readAccountModels({ account })

  if (models) {
    quota.models = models.models
  }

  return quota
}

interface PlanUsage {
  plan?: string
  windows: PlanWindow[]
}

export async function readUsage({
  account,
  refresh = false,
}: {
  account: Account
  refresh?: boolean
}): Promise<PlanUsage | undefined> {
  if (!existsSync(loginFolder({ account }))) {
    return undefined
  }

  const reading = await readAccount({
    account,
    maxAgeMs: refresh ? 0 : USAGE_MS,
  })

  if (reading.failed || reading.auth === 'signed-out') {
    return undefined
  }

  return {
    ...(reading.plan ? { plan: reading.plan } : {}),
    windows: reading.windows,
  }
}

function fittedEffort({
  effort,
  candidate,
}: {
  effort?: string
  candidate: Candidate
}): ReturnType<typeof fitEffort> {
  return effort === undefined ? {} : fitEffort({
    efforts: modelEfforts({
      harness: candidate.harness,
      model: candidate.model,
    }),
    effort,
    name: candidate.model ?? candidate.harness,
  })
}

export function fittedModels({ list }: { list?: Pick<Level, 'effort' | 'models'> }): Candidate[] {
  return orderedModels({ list }).map(model => {
    const { effort } = fittedEffort({
      effort: list?.effort,
      candidate: model,
    })
    const candidate: Candidate = { ...model }
    delete candidate.effort

    return effort === undefined ? candidate : {
      ...candidate,
      effort,
    }
  })
}

export const levelEffort = ({
  dispatch,
  level,
  candidate,
}: {
  dispatch: Pick<TitanDispatch, 'levels'>
  level: LevelName
  candidate: Candidate
}) => fittedEffort({
  effort: levelSetting({
    dispatch,
    level,
  }).effort,
  candidate,
})

export const levelCandidates = ({
  dispatch,
  level,
}: {
  dispatch: Pick<TitanDispatch, 'levels'>
  level: LevelName
}): Candidate[] => fittedModels({
  list: levelSetting({
    dispatch,
    level,
  }),
})

export function ruleCandidates({
  dispatch,
  rule = 'default',
  level,
}: {
  dispatch: TitanDispatch
  rule?: string
  level?: string
}): Candidate[] | undefined {
  if (level !== undefined) {
    return levelCandidates({
      dispatch,
      level: requireLevel({ name: level }),
    })
  }

  if (rule === 'default') {
    return dispatch.default
  }

  const rules = dispatch.rules ?? {}

  return Object.hasOwn(
    rules,
    rule,
  ) ? rules[rule]?.candidates : undefined
}

export function startCandidates({
  dispatch,
  rule,
  level,
  harness,
  override,
  offers,
}: {
  dispatch: TitanDispatch
  rule?: string
  level?: string
  harness?: string
  override?: Override
  offers?: Partial<Record<Harness, string[]>>
}): Candidate[] | undefined {
  const list = ruleCandidates({
    dispatch,
    rule,
    level,
  })
  const listDecides = !harness && !override?.model

  if (listDecides) {
    return list
  }

  const harnesses = HARNESSES

  if (harness && !harnesses.includes(harness as Harness)) {
    throw new TitanError({
      message: `unknown harness: ${harness}`,
      code: 'VALIDATION_ERROR',
    })
  }

  return harnesses.filter(provider => {
    if (harness) {
      return provider === harness
    }

    return Boolean(override?.model && offers?.[provider] && offered({
      harness: provider,
      model: override.model,
      available: offers[provider]!,
    }))
  }).map(provider => ({
    ...(list?.find(c => c.harness === provider)
      ?? dispatch.default?.find(c => c.harness === provider)),
    harness: provider,
  }))
}

function harnessLogins({
  config,
  harness,
  limit,
  explicit,
}: {
  config: EffectiveDispatch
  harness: Harness
  limit: PolisLimit
  explicit: boolean
}): {
  accounts: Record<string, Account>
  names: string[]
} {
  const { accounts } = config
  const registered = Object.values(accounts).some(account => account.provider === harness)
  const folder = defaultLogin({ provider: harness })

  const name = fallbackAccount({ provider: harness })
  const ownLogin = !registered && explicit && existsSync(folder) && inPolis({
    limit,
    account: name,
  })

  if (!ownLogin) {
    return {
      accounts,
      names: harnessAccounts({
        effective: {
          ...config,
          polis: limit,
        },
        harness,
      }),
    }
  }

  return {
    accounts: {
      ...accounts,
      [name]: {
        provider: harness,
        folder,
      },
    },
    names: [name],
  }
}

function nativeModel({
  candidate,
  rows,
}: {
  candidate: Candidate
  rows?: ModelQuota[]
}): ModelQuota | undefined {
  const id = candidate.model?.replace(
    ONE_MILLION,
    '',
  )

  return rows?.find(row => row.id === id || (candidate.harness === 'claude' && id && [
    'opus',
    'sonnet',
    'haiku',
    'fable',
  ].includes(id) && row.id.startsWith(`claude-${id}-`)))
}

function exhausted({ effective }: { effective?: EffectiveQuota }): boolean {
  return effective?.runway?.status === 'exhausted_now' || (effective?.status === 'known' && effective.effectivePercentRemaining !== undefined && effective.effectivePercentRemaining <= 0)
}

const described = ({ override }: { override?: Override }) => Object.entries(override ?? {})
  .map(([
    key,
    value,
  ]) => `${key} ${value === true ? 'on' : value === false ? 'off' : value}`)
  .join(', ')

function quotaWords({
  room,
  percent,
  readAt,
}: {
  room?: Room
  percent?: number
  readAt?: string
}): string {
  const aged = readAt ? `, last good reading ${ageText({ readAt })} old` : ''

  if (room) {
    return `${Math.round(room.left)}% of ${windowWords({ window: room.window })} left${aged}`
  }

  return percent === undefined ? 'quota unknown' : `${percent}% left${aged}`
}

const agentsWords = ({ agents }: { agents: number }): string =>
  `${agents || 'no'} ${agents === 1 ? 'agent' : 'agents'} there`

function ageText({ readAt }: { readAt: string }): string {
  const minutes = Math.max(
    0,
    Math.round((Date.now() - Date.parse(readAt)) / MINUTE_MS),
  )
  const hours = Math.floor(minutes / MINUTES_PER_HOUR)

  return hours ? `${hours}h ${minutes % MINUTES_PER_HOUR}m` : `${minutes}m`
}

const readQuotaWithFallback: ReadQuota = async ({
  name,
  account,
}) => {
  const live = await readQuota({ account })

  if (live.auth === 'signed-out') {
    return live
  }

  const login = {
    account: name,
    folder: loginFolder({ account }),
    provider: account.provider,
  }

  if (live.lastGoodReadAt) {
    try {
      const kept = keptReading(login)

      return {
        ...live,
        effective: live.effective ?? kept?.effective,
        windows: live.effective ? live.windows : kept?.windows,
        models: kept?.models,
      }
    } catch (error) {
      log({
        level: 'warn',
        operation: 'usage.store',
        name,
        error,
      })

      return live
    }
  }

  const effective = live.effective
  const readable = effective && (effective.status === 'known' || exhausted({ effective }))

  if (readable) {
    keepReading({
      ...login,
      reading: live,
      at: new Date(),
    })
    accountsChanged()

    return live
  }

  const kept = keptReading(login)

  return kept ? {
    ...live,
    effective: kept.effective,
    windows: kept.windows,
    models: live.models?.length ? live.models : kept.models,
    lastGoodReadAt: kept.readAt,
  } : live
}

// The account with the most room for one more agent goes first and unknown quota after it; list order breaks a tie.
async function chooseCandidate({
  config,
  level,
  ask,
  limit: polisLimit,
  once = false,
  harness,
  override,
  quota = readQuotaWithFallback,
  offers,
  task,
}: {
  config: EffectiveDispatch
  level?: string
  ask?: string
  limit: PolisLimit
  once?: boolean
  harness?: string
  override?: Override
  quota?: ReadQuota
  offers?: Partial<Record<Harness, string[]>>
  task?: string
}): Promise<DispatchChoice> {
  const {
    dispatch,
    accounts,
  } = config
  // KEEP: Effort and Fast apply to the quota-selected candidate.
  const ownerOverride = Boolean(harness || override?.model || override?.account)
  const requested = override?.account ? accounts[override.account] : undefined

  if (override?.account && (!requested || (harness && requested.provider !== harness))) {
    const registered = Object.keys(accounts)
      .filter(name => !harness || accounts[name]?.provider === harness)

    throw new TitanError({
      code: 'NO_ACCOUNTS',
      message: `account ${override.account} is not registered for the requested harness`,
      help: [
        `Registered accounts: ${registered.join(', ') || 'none'}`,
        'Run `othrys account list` for the registered accounts and their folders',
      ],
    })
  }

  if (!ownerOverride && level === undefined) {
    throw new TitanError({
      message: 'missing level for dispatch',
      code: 'VALIDATION_ERROR',
      help: [
        `Add --level ${LEVELS.join(', ')}, or name --harness, --account or --model`,
        LEVELS_COMMAND,
      ],
    })
  }

  const ownerQuote = ask?.trim()

  harness = harness ?? requested?.provider
  const label = level ?? 'default'
  const limit: PolisLimit = once ? { polis: polisLimit.polis } : polisLimit
  const takesFirstUsable = level !== undefined && !ownerOverride

  if (once && !override?.account) {
    throw new TitanError({
      message: '--once needs the account to use',
      code: 'VALIDATION_ERROR',
      help: ['Add --account <name>'],
    })
  }

  if (override?.account) {
    requireInPolis({
      limit,
      account: override.account,
    })
  }

  const candidates = startCandidates({
    dispatch,
    level,
    harness,
    override,
    offers,
  })

  if (!candidates) {
    throw new TitanError({
      message: `no heads dispatch rule ${label}`,
      code: 'NOT_FOUND',
      help: ['Run `othrys rule list`; Titan must choose a rule for the task'],
    })
  }

  if (harness && !knownHarness({ name: harness })) {
    throw new TitanError({
      message: `unknown harness: ${harness}`,
      code: 'VALIDATION_ERROR',
    })
  }

  if (!candidates.length && override?.model) {
    const known = Object.entries(offers ?? {}).flatMap(([
      provider,
      models,
    ]) => models?.length ? [`${provider}: ${models.join(', ')}`] : [])

    throw new TitanError({
      message: `model ${override.model} is in no model catalog, so Othrys cannot tell which agent runs it`,
      code: 'VALIDATION_ERROR',
      help: [
        'Name --harness or --account to start it anyway',
        ...known.length ? [`Known models: ${known.join('; ')}`] : [],
      ],
    })
  }

  const readings = new Map<string, Promise<QuotaReading>>()

  const readingOf = ({
    name,
    account,
  }: {
    name: string
    account: Account
  }): Promise<QuotaReading> => {
    const started = readings.get(name) ?? Promise.resolve(quota({
      name,
      account,
    }))
    readings.set(
      name,
      started,
    )

    return started
  }

  const evidence = new Map<string, string>()
  const skipped: Skipped[] = []
  const outside: string[] = []
  const lastGood: DispatchRecord['lastGood'] = []

  const skip = ({
    who,
    reason,
  }: Skipped) => {
    evidence.set(
      who,
      `${who}: ${reason}`,
    )
    skipped.push({
      who,
      reason,
    })
  }

  const choices: {
    choice: Omit<DispatchChoice, 'reason'>
    perAgent?: number
  }[] = []
  const fallbacks: {
    choice: Omit<DispatchChoice, 'reason'>
    warning: string
    skipped: Skipped
    kept?: true
  }[] = []

  for (const candidate of candidates) {
    const warnings: string[] = []

    if (harness && candidate.harness !== harness) {
      continue
    }

    const selectedAccount = override?.account ?? candidate.account
    // A named account's catalog is checked after selection, never against another home's list.
    const available = selectedAccount ? undefined : offers?.[candidate.harness]
    const model = override?.model ?? candidate.model

    // A harness whose catalog could not be read leaves the model to the harness rather than to a guess.
    const listed = !model
      || offered({
        harness: candidate.harness,
        model,
        available: available ?? [],
      })

    if (available && (!available.length || !listed)) {
      if (!harness) {
        skip({
          who: `${candidate.harness}/${model}`,
          reason: 'not offered',
        })
        continue
      }

      warnings.push(`${candidate.harness}/${model} is not in the model catalog; started anyway`)
    }

    const {
      accounts: logins,
      names,
    } = harnessLogins({
      config,
      harness: candidate.harness,
      limit,
      explicit: ownerOverride,
    })
    const order = selectedAccount ? [selectedAccount] : names

    if (!order.length) {
      skip({
        who: candidate.harness,
        reason: `no account in polis ${limit.polis}`,
      })
      outside.push(candidate.harness)
    }

    const usable = order.filter(name => {
      const account = logins[name]

      return account && inPolis({
        limit,
        account: name,
      }) && (account.provider === 'agent' || existsSync(loginFolder({ account })))
    })
    const read = new Map(await Promise.all(usable.map(async name => [
      name,
      await readingOf({
        name,
        account: logins[name]!,
      }),
    ] as const)))
    // Nothing below waits, so of starts at the same moment each one counts those before it.
    const agentsOn = agentsOnAccounts()

    for (const key of order) {
      const account = Object.hasOwn(
        logins,
        key,
      ) ? logins[key] : undefined

      if (!account || account.provider !== candidate.harness) {
        throw new TitanError({
          message: `account ${key} is not registered for ${candidate.harness}`,
          code: 'NO_ACCOUNTS',
        })
      }

      if (selectedAccount && !inPolis({
        limit,
        account: key,
      })) {
        skip({
          who: key,
          reason: `not in polis ${limit.polis}`,
        })
        outside.push(key)
        continue
      }

      if (account.provider !== 'agent' && !existsSync(loginFolder({ account }))) {
        if (selectedAccount) {
          throw new TitanError({
            message: `account ${key} has no login folder ${loginFolder({ account })}`,
            code: 'NOT_FOUND',
            help: ['Run `othrys account list` for the registered accounts and their folders'],
          })
        }

        skip({
          who: key,
          reason: 'login folder missing',
        })
        continue
      }

      const reading = read.get(key)!
      const shownAs = accountLabel({
        name: key,
        account,
      })

      const choice = {
        rule: label,
        ...(warnings.length ? { warnings } : {}),
        ...(level === undefined ? {} : { level }),
        candidate,
        ...(ownerOverride ? { ownerOverride: true as const } : {}),
        ...(override && Object.keys(override).length ? { override } : {}),
        polis: limit.polis,
        ...(once ? { once: true as const } : {}),
        account: key,
        provider: account.provider,
        folder: loginFolder({ account }),
      }

      if (reading.auth === 'signed-out') {
        evidence.set(
          key,
          `${shownAs}: reads as signed out`,
        )
        fallbacks.push({
          choice,
          warning: `${key} reads as signed out; started anyway`,
          skipped: {
            who: key,
            reason: 'signed out',
          },
        })
        continue
      }

      const row = nativeModel({
        candidate: {
          ...candidate,
          ...(model ? { model } : {}),
        },
        rows: reading.models,
      })
      // Every scope that applies bounds the candidate: the whole account, and its model's own window.
      const rows = [
        reading.effective,
        row?.state?.stale ? undefined : row?.effective,
      ]
        .filter((scope): scope is EffectiveQuota => Boolean(scope))
      const percents = rows.flatMap(scope => scope.status === 'known' && scope.effectivePercentRemaining !== undefined ? [scope.effectivePercentRemaining] : [])
      const room = tightestRoom({
        scopes: rows,
        windows: reading.windows,
      })
      const agents = agentsOn.get(key) ?? 0
      const otherPolis = selectedAccount ? undefined : onlyAccountOf({
        limit,
        account: key,
      })
      const perAgent = roomPerAgent({
        room,
        agents,
        keepsRoom: otherPolis !== undefined,
      })
      const quotaText = quotaWords({
        room,
        percent: percents.length ? Math.min(...percents) : undefined,
        readAt: reading.lastGoodReadAt,
      })
      const keepsRoom = otherPolis && `keeps room for polis ${otherPolis}`
      evidence.set(
        key,
        `${shownAs}: ${[
          quotaText,
          agentsWords({ agents }),
          ...keepsRoom ? [keepsRoom] : [],
        ].join(', ')}`,
      )

      if (reading.lastGoodReadAt && !lastGood.some(kept => kept.account === key)) {
        lastGood.push({
          account: key,
          readAt: reading.lastGoodReadAt,
        })
      }

      const usedUp = room ? room.left <= 0 : rows.some(scope => exhausted({ effective: scope }))
      const out = usedUp || accountOut({
        account: key,
        model,
      })

      if (!override?.account && out) {
        fallbacks.push({
          choice,
          warning: `${model ? `${key}/${model}` : key} reads as out of quota; started anyway`,
          skipped: {
            who: model ? `${key}/${model}` : key,
            reason: 'quota exhausted',
          },
        })
        continue
      }

      if (keepsRoom && !sparesRoom({ perAgent })) {
        fallbacks.push({
          choice,
          warning: `${key} ${keepsRoom}; started anyway`,
          skipped: {
            who: key,
            reason: keepsRoom,
          },
          kept: true,
        })
        continue
      }

      choices.push({
        choice,
        perAgent: override?.account ? undefined : perAgent,
      })
    }

    if (takesFirstUsable && choices.length) {
      break
    }
  }

  const ranked = choices
    .flatMap(c => c.perAgent === undefined ? [] : [
      {
        ...c,
        perAgent: c.perAgent,
      },
    ])
    .sort((
      a,
      b,
    ) => b.perAgent - a.perAgent)
  const best = ranked[0] ?? choices[0]

  const fallback = best ? undefined : fallbacks.find(({ kept }) => kept) ?? fallbacks[0]

  for (const unused of fallbacks.filter(item => item !== fallback)) {
    skipped.push(unused.skipped)
  }

  if (!best && !fallback && outside.length === skipped.length) {
    throw outsidePolis({
      limit,
      what: level === undefined ? `every ${outside.join(' and ')} account` : `every agent of level ${level} (${outside.join(', ')})`,
    })
  }

  const chosen = (fallback ?? best)?.choice

  if (!chosen) {
    throw new TitanError({
      message: `no usable candidates for ${level === undefined ? 'rule' : 'level'} ${label}; start stopped: ${[...evidence.values()].join('; ')}`,
      code: 'DISPATCH_EXHAUSTED',
      help: ['Tell the owner; Othrys never switches to a weaker rule or an unlisted account'],
    })
  }

  checkEffort({ choice: chosen })

  if (task) {
    startChosen({
      task,
      account: chosen.account,
    })
  }

  const why = [
    evidence.get(chosen.account),
    ...[...evidence].filter(([who]) => who !== chosen.account).map(([
      ,
      text,
    ]) => text),
    ...fallback ? ['nothing else left'] : [],
    ...ownerOverride ? ['owner override; quota does not veto an explicit choice'] : [],
  ].join('; ')
  const { note } = level === undefined || chosen.override?.effort ? {} : levelEffort({
    dispatch: config.dispatch,
    level: requireLevel({ name: level }),
    candidate: chosen.candidate,
  })

  const changed = described({ override: chosen.override })
  const quoteConfirmsChoice = level === 'premium' || ownerOverride

  return {
    ...chosen,
    skipped,
    lastGood,
    ...(chosen.warnings?.length || note || fallback || limit.warning ? {
      warnings: [
        ...limit.warning ? [limit.warning] : [],
        ...chosen.warnings ?? [],
        ...note ? [note] : [],
        ...fallback ? [fallback.warning] : [],
      ],
    } : {}),
    ...(ownerQuote && quoteConfirmsChoice ? { ownerQuote } : {}),
    reason: `${label}: ${chosen.override?.model ?? chosen.candidate.model ?? `${chosen.provider} default`} on ${why}${changed ? `; override ${changed}` : ''}${once ? `; one-off outside polis ${limit.polis}` : ''}`,
  }
}

export async function dispatchTask({
  level,
  ask,
  limit,
  once,
  harness,
  override,
  offers,
  task,
}: {
  level?: string
  ask?: string
  limit: PolisLimit
  once?: boolean
  harness?: string
  override?: Override
  offers?: Partial<Record<Harness, string[]>>
  task?: string
}): Promise<DispatchChoice> {
  return chooseCandidate({
    config: effectiveDispatch(),
    level,
    ask,
    limit,
    once,
    harness,
    override,
    offers,
    task,
  })
}

const lastQuota: ReadQuota = ({
  name,
  account,
}) => {
  if (account.provider === 'agent') {
    return { auth: 'usable' }
  }

  const reading = lastReading({ account })
  const kept = keptReading({
    account: name,
    folder: loginFolder({ account }),
    provider: account.provider,
  })

  const measured = reading?.effective ? reading : kept

  return {
    auth: reading?.auth ?? 'unknown',
    effective: measured?.effective,
    windows: measured?.windows,
    models: kept?.models,
  }
}

export interface LevelNow {
  level: LevelName
  models: Candidate[]
  candidate?: number
  account?: string
  reason: string
  efforts: (string | null)[]
  notes: string[]
}

export async function levelsNow({
  config,
  limit,
  offers,
}: {
  config: EffectiveDispatch
  limit: PolisLimit
  offers?: Partial<Record<Harness, string[]>>
}): Promise<LevelNow[]> {
  return Promise.all(LEVELS.map(async level => {
    const models = levelCandidates({
      dispatch: config.dispatch,
      level,
    })
    const fitted = {
      models: levelSetting({
        dispatch: config.dispatch,
        level,
      }).models,
      efforts: models.map(model => model.effort ?? null),
      notes: models.flatMap(model => levelEffort({
        dispatch: config.dispatch,
        level,
        candidate: model,
      }).note ?? []),
    }

    try {
      const choice = await chooseCandidate({
        config,
        limit,
        level,
        offers,
        quota: lastQuota,
      })

      return {
        level,
        candidate: models.findIndex(model => isDeepStrictEqual(
          model,
          choice.candidate,
        )),
        account: choice.account,
        reason: choice.reason,
        ...fitted,
      }
    } catch (error) {
      if (!(error instanceof TitanError)) {
        throw error
      }

      return {
        level,
        reason: error.message,
        ...fitted,
      }
    }
  }))
}

function checkEffort({ choice }: { choice: Pick<DispatchChoice, 'candidate' | 'override'> }): void {
  const effort = choice.override?.effort ?? choice.candidate.effort
  const problem = effort === undefined ? undefined : effortProblem({
    harness: choice.candidate.harness,
    model: choice.override?.model ?? choice.candidate.model,
    effort,
  })

  if (problem) {
    throw new TitanError({
      message: problem,
      code: 'VALIDATION_ERROR',
      help: [LEVELS_COMMAND],
    })
  }
}

export function overrideOf({ value }: { value: unknown }): Override | undefined {
  if (value === undefined) {
    return undefined
  }

  const given = value && typeof value === 'object' && !Array.isArray(value) ? { ...value } as Record<string, unknown> : undefined

  if (given) {
    delete given.mode
  }

  if (!given || Object.keys(given).some(key => !OVERRIDE_FIELDS.includes(key as keyof Override))) {
    throw new TitanError({
      message: 'an override may only set account, model, effort and fast',
      code: 'VALIDATION_ERROR',
    })
  }

  const [parsed] = parseCandidates({
    value: [
      {
        harness: 'claude',
        ...given,
      },
    ],
  })
  const {
    harness: _harness,
    ...checked
  } = parsed ?? { harness: 'claude' }
  void _harness

  return Object.keys(checked).length ? checked : undefined
}

export function validateChoice({
  value,
  config,
  limit,
}: {
  value: unknown
  config: EffectiveDispatch
  limit: PolisLimit
}): DispatchChoice {
  const sent = value as DispatchChoice | null
  const selectedAccount = sent?.override?.account ?? sent?.candidate?.account
  const logins = sent?.candidate?.harness && !selectedAccount ? harnessLogins({
    config,
    harness: sent.candidate.harness,
    limit,
    explicit: sent.ownerOverride === true,
  }) : undefined
  const accounts = logins?.accounts ?? config.accounts
  const account = sent && Object.hasOwn(
    accounts,
    sent.account,
  )
    ? accounts[sent.account] : undefined
  // A default login's folder is the server's own, whatever the caller's environment named.
  const choice = sent && account && config.fallback
    ? {
      ...sent,
      folder: loginFolder({ account }),
    } : sent
  const rule = choice && ruleCandidates({
    dispatch: config.dispatch,
    level: choice.level,
    rule: choice.rule,
  })

  if (!choice || !account || account.provider !== choice.provider
    || account.provider !== choice.candidate?.harness || loginFolder({ account }) !== choice.folder
    || typeof choice.reason !== 'string' || (selectedAccount && selectedAccount !== choice.account)
    || (choice.once && choice.override?.account !== choice.account)
    || (choice.ownerOverride !== true && !rule?.some(candidate => isDeepStrictEqual(
      candidate,
      choice.candidate,
    )))) {
    throw new TitanError({
      message: 'heads dispatch changed or the choice is invalid; retry task start',
      code: 'VALIDATION_ERROR',
    })
  }

  if (!choice.once) {
    requireInPolis({
      limit,
      account: choice.account,
    })
  }

  parseCandidates({ value: [choice.candidate] })
  const override = overrideOf({ value: choice.override })
  checkEffort({
    choice: {
      candidate: choice.candidate,
      override,
    },
  })

  return {
    ...choice,
    ...(override ? { override } : {}),
  }
}

export function dispatchRecord({ choice }: { choice: DispatchChoice }): DispatchRecord {
  const {
    model,
    effort,
  } = chosenSettings({ choice })

  return {
    ...(choice.level === undefined ? {} : { level: choice.level }),
    account: choice.account,
    polis: choice.polis,
    ...(choice.once ? { once: true } : {}),
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    skipped: choice.skipped ?? [],
    lastGood: choice.lastGood ?? [],
    ...(choice.warnings?.length ? { warnings: choice.warnings } : {}),
    ...(choice.ownerQuote ? { ownerQuote: choice.ownerQuote } : {}),
  }
}

export function chosenSettings({ choice }: { choice: DispatchChoice }): Record<string, string> {
  const {
    harness: _harness,
    account: _account,
    ...candidate
  } = {
    ...choice.candidate,
    ...choice.override,
  }
  void _harness
  void _account

  return Object.fromEntries(Object.entries(candidate).filter(([
    key,
    value,
  ]) => key !== 'mode' && value !== undefined)
    .map(([
      key,
      value,
    ]) => [
      key,
      String(value),
    ]))
}
