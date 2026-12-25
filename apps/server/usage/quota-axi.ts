import { runProcess } from '#core/run-process.ts'
import { loginVariable, type Account } from '#workers/dispatch-config.ts'
import { accountEnvironment } from '#workers/dispatch.ts'
import type { AccountReading, EffectiveQuota, ModelQuota, QuotaState, QuotaWindow, ReadAccount } from './reading.ts'

const QUOTA_RUN_MS = 15_000
const SECONDS_PER_HOUR = 3600

interface ProviderWindow {
  id?: string
  label?: string
  kind?: string
  percentRemaining?: number
  percentUsed?: number
  resetsAt?: string
  pace?: {
    timeRemainingPercent?: number
    burnMultiple?: number
    cycleSeconds?: number
    projectedExhaustedAt?: string
  }
}

interface ProviderQuota {
  provider: string
  plan?: string
  notSetUp?: boolean
  state?: QuotaState
  quotaSemantics?: { effectiveAvailability?: (EffectiveQuota & { scope?: string })[] }
  windows?: ProviderWindow[]
}

const unreadable = ({
  notSetUp,
  state,
}: {
  notSetUp?: boolean
  state?: QuotaState
}) => notSetUp || state?.authStatus === 'unusable'
  || [
    'auth_required',
    'error',
    'unavailable',
  ].includes(state?.status ?? '')

function paceOf({
  pace,
  resetsAt,
}: ProviderWindow): Partial<QuotaWindow> {
  if (!pace) {
    return {}
  }

  const hours = pace.cycleSeconds && pace.cycleSeconds / SECONDS_PER_HOUR
  const burn = pace.burnMultiple
  const perHour = hours && burn !== undefined ? burn * 100 / hours : undefined
  const emptyAt = pace.projectedExhaustedAt
  const emptyBeforeReset = emptyAt && resetsAt && Date.parse(emptyAt) < Date.parse(resetsAt)

  return {
    ...(pace.timeRemainingPercent === undefined ? {} : { timeLeft: pace.timeRemainingPercent }),
    ...(hours ? { hours } : {}),
    ...(perHour === undefined ? {} : { perHour }),
    ...(emptyBeforeReset ? { emptyAt } : {}),
  }
}

function windowOf({ window }: { window: ProviderWindow }): QuotaWindow | undefined {
  const used = window.percentUsed
    ?? (window.percentRemaining === undefined ? undefined : 100 - window.percentRemaining)

  if (!window.label || used === undefined) {
    return undefined
  }

  return {
    label: window.label,
    used,
    ...(window.id ? { id: window.id } : {}),
    ...(window.kind === 'model' ? { forModel: true } : {}),
    ...(window.resetsAt ? { resetsAt: window.resetsAt } : {}),
    ...paceOf(window),
  }
}

function quotaArgs({
  account,
  env,
  command,
  maxAge = '0',
}: {
  account: Account
  env: NodeJS.ProcessEnv
  command?: string
  maxAge?: string
}): string[] {
  const named = Boolean(env[loginVariable({ provider: account.provider })])
  const profileOnly = !command && named && account.provider === 'codex' && !env.QUOTA_AXI_SNAPSHOT

  return [
    ...(command ? [command] : []),
    '--provider',
    account.provider,
    ...(profileOnly ? ['--profile-only'] : []),
    '--no-credential-refresh',
    '--max-age',
    maxAge,
    '--full',
    '--json',
  ]
}

function parsed({ stdout }: { stdout: string }): unknown {
  try {
    return JSON.parse(stdout)
  } catch {
    return undefined
  }
}

const REUSE_AGE = '5m'

export const readQuotaAxi: ReadAccount = async ({
  account,
  reuse = false,
}) => {
  const readAt = Date.now()
  const env = accountEnvironment({ account })
  const result = await runProcess({
    command: 'quota-axi',
    args: quotaArgs({
      account,
      env,
      maxAge: reuse ? REUSE_AGE : '0',
    }),
    env,
    timeout: QUOTA_RUN_MS,
  })
  const report = parsed({ stdout: result.stdout }) as { providers?: ProviderQuota[] } | undefined
  const rows = Array.isArray(report?.providers) ? report.providers : []
  const row = rows.find(p => p?.provider === account.provider)

  if (!row) {
    return {
      auth: 'unknown',
      windows: [],
      readAt,
      failed: true,
    }
  }

  const state = row.state
  let auth: AccountReading['auth'] = 'unknown'
  const after = state?.retryAfter
  const retryAfter = after && Number.isFinite(Date.parse(after)) ? { retryAfter: after } : {}

  if (state?.status === 'rate_limited') {
    return {
      auth,
      ...(row.plan ? { plan: row.plan } : {}),
      windows: [],
      readAt,
      failed: true,
      ...retryAfter,
    }
  }

  if (unreadable(row)) {
    return {
      auth,
      windows: [],
      readAt,
      failed: true,
    }
  }

  if (state?.authStatus === 'usable' || state?.authStatus === 'expired_refreshable'
    || (!state?.authStatus && state?.status === 'fresh' && !state.stale)) {
    auth = 'usable'
  }

  return {
    auth,
    readAt,
    ...(row.plan ? { plan: row.plan } : {}),
    windows: (row.windows ?? []).flatMap(window => windowOf({ window }) ?? []),
    ...(!state?.stale ? { effective: row.quotaSemantics?.effectiveAvailability?.find(scope => scope.scope === 'all_models') } : {}),
    ...retryAfter,
  }
}

export async function readQuotaAxiModels({
  account,
  reuse = false,
}: {
  account: Account
  reuse?: boolean
}): Promise<{
  models: ModelQuota[]
} | undefined> {
  const env = accountEnvironment({ account })
  const result = await runProcess({
    command: 'quota-axi',
    args: quotaArgs({
      account,
      env,
      command: 'models',
      maxAge: reuse ? REUSE_AGE : '0',
    }),
    env,
    timeout: QUOTA_RUN_MS,
  })
  const report = parsed({ stdout: result.stdout }) as { models?: ModelQuota[] } | undefined

  if (!Array.isArray(report?.models)) {
    return undefined
  }

  return { models: report.models.filter(row => row?.provider === account.provider) }
}
