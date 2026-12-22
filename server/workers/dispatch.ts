import { runFile } from '#core/run-process.ts'
import { HARNESSES, knownHarness, providerIdOf } from './providers.ts'
import { isDeepStrictEqual } from 'node:util'
import { existsSync } from 'node:fs'
import { harnessControls } from './controls.ts'
import type { PlanWindow } from './provider.ts'
import { TitanError } from '#store/errors.ts'
import type { DispatchRecord, StartOverride } from './model.ts'
import { LEVELS, offered, ONE_MILLION } from './dispatch-check.ts'
import { readSettingsFile } from '#settings/file.ts'
import { keepReading, keptReading } from './quota-store.ts'
import { observeAvailableUsage } from './account-waits.ts'
import { candidates as parseCandidates, defaultLogin, effectiveDispatch, loginFolder, loginVariable, type Account, type Candidate, type EffectiveDispatch, type Harness, type LevelName, type TitanDispatch } from './dispatch-config.ts'

interface EffectiveQuota {
  status?: string
  effectivePercentRemaining?: number
  runway?: { status?: string }
  selection?: {
    status?: string
    spendPriority?: number
  }
}
interface QuotaState {
  status?: string
  authStatus?: string
  stale?: boolean
}
interface ModelQuota {
  provider: string
  id: string
  label?: string
  effective?: EffectiveQuota
  state?: QuotaState
}
interface ProviderQuota {
  provider: string
  notSetUp?: boolean
  state?: QuotaState
  quotaSemantics?: { effectiveAvailability?: (EffectiveQuota & { scope?: string })[] }
}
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
  account: string
  provider: Harness
  folder: string
  reason: string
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
const QUOTA_RUN = {
  timeout: 15000,
  maxBuffer: 4 * 1024 * 1024,
}

export async function readQuota({ account }: { account: Account }): Promise<QuotaReading> {
  if (account.provider === 'agent') {
    return { auth: 'usable' }
  }

  const readAt = Date.now()

  if (!existsSync(loginFolder({ account }))) {
    return { auth: 'signed-out' }
  }

  const env = accountEnvironment({ account })
  // quota-axi reads one named login folder only through quota; a default login is read as its harness reads it.
  const profileOnly = Boolean(env[loginVariable({ provider: account.provider })])
  const run = async ({ command }: { command?: string }): Promise<unknown> =>
    JSON.parse((await runFile({
      command: 'quota-axi',
      args: [
        ...(command ? [command] : []),
        '--provider',
        account.provider,
        ...(!command && profileOnly ? ['--profile-only'] : []),
        '--no-credential-refresh',
        '--max-age',
        '0',
        '--full',
        '--json',
      ],
      options: {
        ...QUOTA_RUN,
        env,
      },
    })).stdout)
  let reading: QuotaReading = { auth: 'unknown' }

  try {
    const report = await run({}) as { providers?: ProviderQuota[] }
    const row = report.providers?.find(p => p.provider === account.provider)
    const state = row?.state
    reading = {
      auth: row?.notSetUp || state?.authStatus === 'unusable' || (!state?.authStatus && state?.status === 'auth_required') ? 'signed-out'
        : state?.authStatus === 'usable' || state?.authStatus === 'expired_refreshable' ? 'usable' : 'unknown',
      effective: !state?.stale ? row?.quotaSemantics?.effectiveAvailability?.find(scope => scope.scope === 'all_models') : undefined,
    }
  } catch { /* Missing quota evidence is usable, with uncertainty recorded. */ }

  if (reading.auth === 'signed-out') {
    return reading
  }

  try {
    const report = await run({ command: 'models' }) as { models?: ModelQuota[] }
    reading.models = report.models?.filter(row => row.provider === account.provider)

    if (reading.models?.some(row => row.state?.authStatus === 'unusable' || (!row.state?.authStatus && row.state?.status === 'auth_required'))) {
      reading.auth = 'signed-out'
    }
  } catch { /* Harness defaults remain usable when quota-axi is unavailable. */ }

  if (reading.auth === 'usable' && (reading.effective?.effectivePercentRemaining ?? 0) > 0) {
    observeAvailableUsage({
      account,
      available: true,
      readAt,
    })
  }

  return reading
}

interface PlanUsage {
  plan?: string
  windows: PlanWindow[]
}

const USAGE_CACHE_MS = 5 * 60_000
// The composer's plan windows: one quota-axi read per login every USAGE_CACHE_MS, shared by every
// tab and Titan, so a hover never waits on the vendor. A failed read is not kept.
const usageCache = new Map<string, {
  at: number
  result: Promise<PlanUsage | undefined>
}>()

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

  const key = `${account.provider}\n${loginFolder({ account })}\n${process.env.QUOTA_AXI_SNAPSHOT ?? ''}`
  const cached = usageCache.get(key)

  if (!refresh && cached && Date.now() - cached.at < USAGE_CACHE_MS) {
    return cached.result
  }

  const result = usageReading({ account })
  const entry = {
    at: Date.now(),
    result,
  }
  usageCache.set(
    key,
    entry,
  )
  let successful = false

  try {
    const usage = await result
    successful = usage !== undefined

    if (usage) {
      observeAvailableUsage({
        account,
        windows: usage.windows,
        readAt: entry.at,
      })
    }

    return usage
  } finally {
    if (!successful && usageCache.get(key) === entry) {
      usageCache.delete(key)
    }
  }
}

async function usageReading({ account }: { account: Account }): Promise<PlanUsage | undefined> {
  const env = accountEnvironment({ account })

  try {
    const { stdout } = await runFile({
      command: 'quota-axi',
      args: [
        '--provider',
        account.provider,
        // A snapshot answers for every login, and quota-axi refuses a profile read against one.
        ...(env[loginVariable({ provider: account.provider })] && !env.QUOTA_AXI_SNAPSHOT
          ? ['--profile-only'] : []),
        '--no-credential-refresh',
        // The server cache above is the only one, so a reading is never older than it.
        '--max-age',
        '0',
        '--json',
      ],
      options: {
        ...QUOTA_RUN,
        env,
      },
    })
    const row = (JSON.parse(stdout) as {
      providers?: {
        provider: string
        plan?: string
        notSetUp?: boolean
        windows?: {
          label?: string
          percentRemaining?: number
          percentUsed?: number
          resetsAt?: string
        }[]
      }[]
    }).providers?.find(p => p.provider === account.provider)

    return row && !row.notSetUp ? {
      ...(row.plan ? { plan: row.plan } : {}),
      windows: (row.windows ?? []).flatMap(window => {
        const used = window.percentUsed
          ?? (window.percentRemaining === undefined ? undefined : 100 - window.percentRemaining)

        return window.label && used !== undefined ? [
          {
            label: window.label,
            used,
            ...(window.resetsAt ? { resetsAt: window.resetsAt } : {}),
          },
        ] : []
      }),
    } : undefined
  } catch {
    return undefined
  }
}

function levelCandidates({
  dispatch,
  level,
}: {
  dispatch: TitanDispatch
  level: string
}): Candidate[] | undefined {
  const { levels } = dispatch

  if (!levels || !Object.hasOwn(
    levels,
    level,
  )) {
    return undefined
  }

  const found = levels[level as LevelName]

  return found?.models.map(model => ({
    ...model,
    effort: model.effort ?? found.effort,
  }))
}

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
      level,
    })
  }

  if (rule === 'default') {
    return dispatch.default
  }

  return Object.hasOwn(
    dispatch.rules,
    rule,
  ) ? dispatch.rules[rule]?.candidates : undefined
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
  const unknownLevel = level !== undefined && !list
  const listDecides = !harness && !override?.model

  if (unknownLevel || listDecides) {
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
      ?? dispatch.default.find(c => c.harness === provider)),
    harness: provider,
  }))
}

function overrideAccounts({
  config,
  harness,
  project,
}: {
  config: EffectiveDispatch
  harness: Harness
  project?: string
}): {
  accounts: Record<string, Account>
  order: string[]
} {
  const configured = project ? config.dispatch.projects[project]?.[harness] : undefined
  const order = configured?.length ? configured : config.dispatch.workers[harness]

  if (order?.length) {
    return {
      accounts: config.accounts,
      order,
    }
  }

  const registered = Object.keys(config.accounts)
    .filter(key => config.accounts[key]?.provider === harness)
  const key = `${harness}:default`
  const folder = defaultLogin({ provider: harness })

  if (registered.length || !existsSync(folder)) {
    return {
      accounts: config.accounts,
      order: registered,
    }
  }

  return {
    accounts: {
      ...config.accounts,
      [key]: {
        provider: harness,
        folder,
      },
    },
    order: [key],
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
  titanId,
  project,
  harness,
  override,
  quota = readQuota,
  offers,
}: {
  config: EffectiveDispatch
  rule?: string
  level?: string
  ask?: string
  titanId?: string
  project?: string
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
    throw new TitanError({
      code: 'NO_ACCOUNTS',
      message: `account ${override.account} is not registered for the requested harness`,
    })
  }

  if (!ownerOverride && level === undefined && rule === undefined) {
    throw new TitanError({
      message: 'missing level for dispatch',
      code: 'VALIDATION_ERROR',
      help: [`Add --level ${LEVELS.join(', ')}; premium needs the owner's request`],
    })
  }

  const ownerQuote = ask?.trim()

  if (level === 'premium' && !ownerQuote) {
    throw new TitanError({
      message: 'premium needs the owner\'s words',
      code: 'VALIDATION_ERROR',
      help: ['Add --ask "<exact owner words>" with the owner\'s request for the premium level'],
    })
  }

  harness = harness ?? requested?.provider
  const label = level ?? rule ?? 'default'
  const takesFirstUsable = level !== undefined && !ownerOverride
  const use = titanUse({ titanId })

  if (override?.account && requested && !allowed({
    use,
    name: override.account,
    provider: requested.provider,
  })) {
    throw new TitanError({
      code: 'ACCOUNT_NOT_ALLOWED',
      message: `account ${override.account} is not in titans.${titanId}.dispatch.use`,
      help: ['Ask the owner to add it to this Titan’s use list in settings.json'],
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

  if (!candidates && level !== undefined) {
    throw new TitanError({
      message: `no dispatch level ${level}`,
      code: 'NOT_FOUND',
      help: [`Configured levels: ${Object.keys(dispatch.levels ?? {}).join(', ') || 'none'}; add one to dispatch.levels in settings.json`],
    })
  }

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
    throw new TitanError({
      message: `model ${override.model}: not offered by the harness catalogs`,
      code: 'VALIDATION_ERROR',
    })
  }

  const readings = new Map<string, QuotaReading>()
  const evidence = new Set<string>()
  const skipped: Skipped[] = []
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
  const projectOrders = project ? dispatch.projects[project] : undefined

  for (const candidate of candidates) {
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
      skip({
        who: `${candidate.harness}/${model}`,
        reason: 'not offered',
      })
      continue
    }

    const projectOrder = projectOrders?.[candidate.harness]
    const explicit = ownerOverride ? overrideAccounts({
      config,
      harness: candidate.harness,
      project,
    }) : undefined
    const listedOrder = projectOrder?.length ? projectOrder : dispatch.workers[candidate.harness]
    const order = selectedAccount ? [selectedAccount] : explicit?.order ?? listedOrder ?? []
    const logins = explicit?.accounts ?? accounts

    if (!order.length) {
      skip({
        who: candidate.harness,
        reason: 'no worker accounts listed',
      })
    }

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

      if (!allowed({
        use,
        name: key,
        provider: account.provider,
      })) {
        skip({
          who: key,
          reason: `not in titans.${titanId}.dispatch.use`,
        })
        continue
      }

      let reading = readings.get(key)

      if (!reading) {
        reading = rule === undefined ? await readQuotaWithFallback({
          name: key,
          account,
          quota,
        }) : await quota({ account })
        readings.set(
          key,
          reading,
        )
      }

      if (reading.auth === 'signed-out' && ownerOverride) {
        skip({
          who: key,
          reason: 'signed out',
        })
        continue
      }

      if (reading.auth === 'signed-out') {
        throw new TitanError({
          message: `account ${key} is signed out; start stopped`,
          code: 'ACCOUNT_SIGNED_OUT',
          help: [`Sign in to ${loginFolder({ account })}, then retry; tell the owner if sign-in is needed`],
        })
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

      if (!ownerOverride && rows.some(scope => exhausted({ effective: scope }))) {
        skip({
          who: model ? `${key}/${model}` : key,
          reason: 'quota exhausted',
        })
        continue
      }

      const choice = {
        rule: label,
        ...(level === undefined ? {} : { level }),
        candidate,
        ...(ownerOverride ? { ownerOverride: true as const } : {}),
        ...(override && Object.keys(override).length ? { override } : {}),
        account: key,
        provider: account.provider,
        folder: loginFolder({ account }),
      }
      choices.push({
        choice,
        priority: ownerOverride && candidates.length === 1 ? undefined : priority,
      })
      break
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

  if (!choices.length) {
    throw new TitanError({
      message: `no usable candidates for ${level === undefined ? 'rule' : 'level'} ${label}; start stopped: ${[...evidence].join('; ')}`,
      code: 'DISPATCH_EXHAUSTED',
      help: ['Tell the owner; Othrys never switches to a weaker rule or an unlisted account'],
    })
  }

  const chosen = (best ?? tied[0]!).choice
  const how = takesFirstUsable ? 'first usable model' : howChosen({
    ownerOverride,
    tied: tied.length,
    best: best?.priority,
  })
  const changed = described({ override: chosen.override })
  const quoteConfirmsChoice = level === 'premium' || ownerOverride

  return {
    ...chosen,
    skipped,
    lastGood,
    ...(ownerQuote && quoteConfirmsChoice ? { ownerQuote } : {}),
    reason: `${label}: ${chosen.override?.model ?? chosen.candidate.model ?? `${chosen.provider} default`} on ${chosen.account}; ${[...evidence].sort().join('; ')}; ${how}${changed ? `; override ${changed}` : ''}`,
  }
}

export async function dispatchTask({
  level,
  ask,
  titanId,
  project,
  harness,
  override,
  offers,
}: {
  level?: string
  ask?: string
  titanId?: string
  project?: string
  harness?: string
  override?: Override
  offers?: Partial<Record<Harness, string[]>>
}): Promise<DispatchChoice> {
  return chooseCandidate({
    config: effectiveDispatch(),
    level,
    ask,
    titanId,
    project,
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
  offers,
  quota = keptQuota,
}: {
  config: EffectiveDispatch
  offers?: Partial<Record<Harness, string[]>>
  quota?: ReadQuota
}): Promise<RuleNow[]> {
  return Promise.all([
    'default',
    ...Object.keys(config.dispatch.rules),
  ].map(async rule => {
    try {
      const choice = await chooseCandidate({
        config,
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

// An Othrys-hosted agent takes only the values its own setting pickers offer.
function hostedOverride({
  harness,
  override,
}: {
  harness: Harness
  override?: Override
}): void {
  const controls = harnessControls({
    provider: providerIdOf({ harness }),
    hosted: true,
  })

  const value = override?.effort

  if (value === undefined) {
    return
  }

  const options = controls?.controls.find(control => control.setting === 'effort')?.options
    .map(option => option.value) ?? []

  if (!options.includes(value)) {
    throw new TitanError({
      message: `${harness} has no effort ${value}`,
      code: 'VALIDATION_ERROR',
      help: [`Use one of: ${options.join(', ')}`],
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
  project,
  titanId,
}: {
  value: unknown
  config: EffectiveDispatch
  project?: string
  titanId: string
}): DispatchChoice {
  const sent = value as DispatchChoice | null
  const logins = sent?.ownerOverride === true && sent.candidate?.harness
    ? overrideAccounts({
      config,
      harness: sent.candidate.harness,
      project,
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
  const projectOrder = project && config.dispatch.projects[project]?.[account?.provider ?? 'claude']
  const order = projectOrder?.length ? projectOrder : config.dispatch.workers[account?.provider ?? 'claude']
  const selectedAccount = choice?.override?.account ?? choice?.candidate?.account
  const allowedOrder = selectedAccount ? [selectedAccount] : logins?.order ?? order

  if (!choice || !account || account.provider !== choice.provider
    || account.provider !== choice.candidate?.harness || loginFolder({ account }) !== choice.folder
    || typeof choice.reason !== 'string' || !allowedOrder?.includes(choice.account)
    || (choice.ownerOverride !== true && !rule?.some(candidate => isDeepStrictEqual(
      candidate,
      choice.candidate,
    )))) {
    throw new TitanError({
      message: 'heads dispatch changed or the choice is invalid; retry task start',
      code: 'VALIDATION_ERROR',
    })
  }

  if (!allowed({
    use: titanUse({ titanId }),
    name: choice.account,
    provider: choice.provider,
  })) {
    throw new TitanError({
      code: 'ACCOUNT_NOT_ALLOWED',
      message: `account ${choice.account} is not in titans.${titanId}.dispatch.use`,
      help: ['The Titan’s use list changed while the start was pending; retry task start'],
    })
  }

  parseCandidates({ value: [choice.candidate] })
  const override = overrideOf({ value: choice.override })
  hostedOverride({
    harness: choice.candidate.harness,
    override,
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
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    skipped: choice.skipped ?? [],
    lastGood: choice.lastGood ?? [],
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
