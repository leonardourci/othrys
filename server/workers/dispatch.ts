import { readAccount, readAccountModels, USAGE_MS, type EffectiveQuota, type ModelQuota } from '#usage/usage.service.ts'
import { log } from '#core/diagnostics.ts'
import { HARNESSES, knownHarness } from './providers.ts'
import { isDeepStrictEqual } from 'node:util'
import { existsSync } from 'node:fs'
import type { PlanWindow } from './provider.ts'
import { TitanError } from '#store/errors.ts'
import type { DispatchRecord, StartOverride } from './model.ts'
import { inPolis, outsidePolis, type PolisLimit } from '#poleis/poleis.service.ts'
import { effortProblem, fallbackAccount, fitEffort, offered, ONE_MILLION } from './dispatch-check.ts'
import { LEVELS, LEVELS_COMMAND, levelSetting, orderedModels, requireLevel, type LevelName } from './levels.ts'
import { modelEfforts } from './model-catalog.ts'
import { readSettingsFile } from '#settings/file.ts'
import { keepReading, keptReading } from './quota-store.ts'
import { observeAvailableUsage } from './account-waits.ts'
import { candidates as parseCandidates, defaultLogin, effectiveDispatch, loginFolder, loginVariable, type Account, type Candidate, type EffectiveDispatch, type Harness, type Level, type TitanDispatch } from './dispatch-config.ts'

export interface QuotaReading {
  auth: 'usable' | 'signed-out' | 'unknown'
  models?: ModelQuota[]
  effective?: EffectiveQuota
  lastGoodReadAt?: string
}
export type ReadQuota = ({ account }: { account: Account }) => QuotaReading | Promise<QuotaReading>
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

  // Naming the default folder explicitly is not the default login: Claude Code then looks for other credentials.
  if (!env[variable] && loginFolder({ account }) === defaultLogin({
    provider,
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

  if (quota.auth === 'usable' && (quota.effective?.effectivePercentRemaining ?? 0) > 0) {
    observeAvailableUsage({
      account,
      available: true,
      readAt: reading.readAt,
    })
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

  observeAvailableUsage({
    account,
    windows: reading.windows,
    readAt: reading.readAt,
  })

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
  const registered = Object.keys(accounts).filter(name => accounts[name]!.provider === harness)
  const folder = defaultLogin({ provider: harness })

  const name = fallbackAccount({ provider: harness })
  const ownLogin = !registered.length && explicit && existsSync(folder) && inPolis({
    limit,
    account: name,
  })

  if (!ownLogin) {
    const listed = limit.accounts ?? registered

    return {
      accounts,
      names: listed.filter(name => registered.includes(name)),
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

const known = ({ row }: { row: EffectiveQuota }): number | undefined => {
  const score = row.selection?.status === 'known' ? row.selection.spendPriority : undefined

  return typeof score === 'number' && Number.isFinite(score) ? score : undefined
}

const described = ({ override }: { override?: Override }) => Object.entries(override ?? {})
  .map(([
    key,
    value,
  ]) => `${key} ${value === true ? 'on' : value === false ? 'off' : value}`)
  .join(', ')

function howChosen({
  ownerOverride,
  tied,
  best,
}: {
  ownerOverride: boolean
  tied: number
  best?: number
}): string {
  if (ownerOverride) {
    return 'owner override; quota does not veto an explicit choice'
  }

  if (tied > 1) {
    return `${best === undefined ? 'quota unknown' : `tie at spendPriority ${best}`}; first listed candidate`
  }

  return best === undefined ? 'only usable candidate; quota unknown' : 'selected by highest known spendPriority; unknown quota ranks below known'
}

export function titanUse({ titanId }: { titanId?: string }): string[] | undefined {
  return titanId ? readSettingsFile().document.titans[titanId]?.dispatch?.use : undefined
}

export function allowed({
  use,
  name,
  provider,
}: {
  use?: string[]
  name: string
  provider: string
}): boolean {
  return !use || use.includes(name) || use.includes(provider)
}

function ageText({ readAt }: { readAt: string }): string {
  const minutes = Math.max(
    0,
    Math.round((Date.now() - Date.parse(readAt)) / MINUTE_MS),
  )
  const hours = Math.floor(minutes / MINUTES_PER_HOUR)

  return hours ? `${hours}h ${minutes % MINUTES_PER_HOUR}m` : `${minutes}m`
}

async function readQuotaWithFallback({
  name,
  account,
  quota,
}: {
  name: string
  account: Account
  quota: ReadQuota
}): Promise<QuotaReading> {
  const live = await quota({ account })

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
  const readable = effective && (effective.status === 'known' || exhausted({ effective }) || known({ row: effective }) !== undefined)

  if (readable) {
    keepReading({
      ...login,
      reading: live,
      at: new Date(),
    })

    return live
  }

  const kept = keptReading(login)

  return kept ? {
    ...live,
    effective: kept.effective,
    models: live.models?.length ? live.models : kept.models,
    lastGoodReadAt: kept.readAt,
  } : live
}

// Known spendPriority ranks first and unknown quota after it; list order breaks a tie.
async function chooseCandidate({
  config,
  rule,
  level,
  ask,
  limit: polisLimit,
  once = false,
  harness,
  override,
  quota = readQuota,
  offers,
}: {
  config: EffectiveDispatch
  rule?: string
  level?: string
  ask?: string
  limit: PolisLimit
  once?: boolean
  harness?: string
  override?: Override
  quota?: ReadQuota
  offers?: Partial<Record<Harness, string[]>>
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

  if (!ownerOverride && level === undefined && rule === undefined) {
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
  const label = level ?? rule ?? 'default'
  const limit = once ? { polis: polisLimit.polis } : polisLimit
  // A named account outside the older settings' order counts as a one-off, so poleis written later leave its task running.
  const namedOutside = override?.account !== undefined && limit.accounts !== undefined
    && !limit.accounts.includes(override.account)
  const oneOff = once || namedOutside
  const takesFirstUsable = level !== undefined && !ownerOverride

  if (once && !override?.account) {
    throw new TitanError({
      message: '--once needs the account to use',
      code: 'VALIDATION_ERROR',
      help: ['Add --account <name>'],
    })
  }

  if (override?.account && !inPolis({
    limit,
    account: override.account,
  })) {
    throw outsidePolis({
      limit,
      what: `account ${override.account}`,
    })
  }

  const candidates = startCandidates({
    dispatch,
    rule,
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

  if (!ownerOverride && (!dispatch.main || !Object.hasOwn(
    accounts,
    dispatch.main,
  ))) {
    throw new TitanError({
      message: 'heads dispatch needs a registered main account',
      code: 'NO_ACCOUNTS',
      help: ['Add a main account and set the account order in Settings.'],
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
    const started = readings.get(name) ?? (rule === undefined ? readQuotaWithFallback({
      name,
      account,
      quota,
    }) : Promise.resolve(quota({ account })))
    readings.set(
      name,
      started,
    )

    return started
  }

  const evidence = new Set<string>()
  const skipped: Skipped[] = []
  const outside: string[] = []
  const lastGood: DispatchRecord['lastGood'] = []

  const skip = ({
    who,
    reason,
  }: Skipped) => {
    evidence.add(`${who}: ${reason}`)
    skipped.push({
      who,
      reason,
    })
  }

  const choices: {
    choice: Omit<DispatchChoice, 'reason'>
    priority?: number
  }[] = []
  const fallbacks: {
    choice: Omit<DispatchChoice, 'reason'>
    warning: string
    skipped: Skipped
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
    await Promise.all(usable.map(name => readingOf({
      name,
      account: logins[name]!,
    })))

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

      const reading = await readingOf({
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
        ...(oneOff ? { once: true as const } : {}),
        account: key,
        provider: account.provider,
        folder: loginFolder({ account }),
      }

      if (reading.auth === 'signed-out') {
        evidence.add(`${key}: reads as signed out`)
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
      const scores = rows.flatMap(scope => known({ row: scope }) ?? [])
      const priority = scores.length && scores.length === rows.length
        ? Math.min(...scores) : undefined
      const measured = percents.length ? `${Math.min(...percents)}%` : 'quota unknown'
      const aged = reading.lastGoodReadAt ? `, last good reading ${ageText({ readAt: reading.lastGoodReadAt })} old` : ''
      evidence.add(`${key}${model ? `/${model}` : ''}: ${measured}${aged}${priority === undefined ? '' : `, spendPriority ${priority}`}`)

      if (reading.lastGoodReadAt && !lastGood.some(kept => kept.account === key)) {
        lastGood.push({
          account: key,
          readAt: reading.lastGoodReadAt,
        })
      }

      if (!override?.account && rows.some(scope => exhausted({ effective: scope }))) {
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

      choices.push({
        choice,
        priority: override?.account ? undefined : priority,
      })
    }

    if (takesFirstUsable && choices.length) {
      break
    }
  }

  const ranked = choices
    .flatMap(c => c.priority === undefined ? [] : [
      {
        ...c,
        priority: c.priority,
      },
    ])
    .sort((
      a,
      b,
    ) => b.priority - a.priority)
  const best = ranked[0]
  const tied = best ? ranked.filter(c => c.priority === best.priority) : choices

  const fallback = choices.length ? undefined : fallbacks[0]

  for (const unused of fallbacks.filter(item => item !== fallback)) {
    skipped.push(unused.skipped)
  }

  if (!choices.length && !fallback && outside.length === skipped.length) {
    throw outsidePolis({
      limit,
      what: level === undefined ? `every ${outside.join(' and ')} account` : `every agent of level ${level} (${outside.join(', ')})`,
    })
  }

  if (!choices.length && !fallback) {
    throw new TitanError({
      message: `no usable candidates for ${level === undefined ? 'rule' : 'level'} ${label}; start stopped: ${[...evidence].join('; ')}`,
      code: 'DISPATCH_EXHAUSTED',
      help: ['Tell the owner; Othrys never switches to a weaker rule or an unlisted account'],
    })
  }

  const chosen = fallback?.choice ?? (best ?? tied[0]!).choice
  const firstUsable = tied.length === choices.length ? 'first usable model' : 'first usable model, on the account with the most quota to spare'
  const how = fallback ? 'nothing else left' : takesFirstUsable ? firstUsable : howChosen({
    ownerOverride,
    tied: tied.length,
    best: best?.priority,
  })
  checkEffort({ choice: chosen })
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
    ...(chosen.warnings?.length || note || fallback ? {
      warnings: [
        ...chosen.warnings ?? [],
        ...note ? [note] : [],
        ...fallback ? [fallback.warning] : [],
      ],
    } : {}),
    ...(ownerQuote && quoteConfirmsChoice ? { ownerQuote } : {}),
    reason: `${label}: ${chosen.override?.model ?? chosen.candidate.model ?? `${chosen.provider} default`} on ${chosen.account}; ${[...evidence].sort().join('; ')}; ${how}${changed ? `; override ${changed}` : ''}${oneOff ? `; one-off outside polis ${limit.polis}` : ''}`,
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
}: {
  level?: string
  ask?: string
  limit: PolisLimit
  once?: boolean
  harness?: string
  override?: Override
  offers?: Partial<Record<Harness, string[]>>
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
  })
}

export interface RuleNow {
  rule: string
  // The list position of the candidate that would start; absent when none can.
  candidate?: number
  account?: string
  reason: string
}

// ponytail: a reading is kept for a minute so Settings can ask after each edit; reads are synchronous like a start's, so the first one per login holds the server.
const NOW_QUOTA_MS = 60_000
const recentQuota = new Map<string, {
  at: number
  reading: QuotaReading
}>()

const keptQuota: ReadQuota = async ({ account }) => {
  const key = `${account.provider}:${loginFolder({ account })}`
  const kept = recentQuota.get(key)

  if (kept && Date.now() - kept.at < NOW_QUOTA_MS) {
    return kept.reading
  }

  const reading = await readQuota({ account })
  recentQuota.set(
    key,
    {
      at: Date.now(),
      reading,
    },
  )

  return reading
}

export async function startsNow({
  config,
  limit,
  offers,
  quota = keptQuota,
}: {
  config: EffectiveDispatch
  limit: PolisLimit
  offers?: Partial<Record<Harness, string[]>>
  quota?: ReadQuota
}): Promise<RuleNow[]> {
  return Promise.all([
    ...config.dispatch.default ? ['default'] : [],
    ...Object.keys(config.dispatch.rules ?? {}),
  ].map(async rule => {
    try {
      const choice = await chooseCandidate({
        config,
        limit,
        rule,
        offers,
        quota,
      })

      return {
        rule,
        candidate: ruleCandidates({
          dispatch: config.dispatch,
          rule,
        })!.indexOf(choice.candidate),
        account: choice.account,
        reason: choice.reason,
      }
    } catch (error) {
      if (!(error instanceof TitanError)) {
        throw error
      }

      return {
        rule,
        reason: error.message,
      }
    }
  }))
}

export interface LevelNow {
  level: LevelName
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
  quota = keptQuota,
}: {
  config: EffectiveDispatch
  limit: PolisLimit
  offers?: Partial<Record<Harness, string[]>>
  quota?: ReadQuota
}): Promise<LevelNow[]> {
  return Promise.all(LEVELS.map(async level => {
    const models = levelCandidates({
      dispatch: config.dispatch,
      level,
    })
    const fitted = {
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
        quota,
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

  if (!choice.once && !inPolis({
    limit,
    account: choice.account,
  })) {
    throw outsidePolis({
      limit,
      what: `account ${choice.account}`,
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
