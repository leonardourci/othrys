import { runProcess } from '#core/run-process.ts'
import { loginVariable, type Account } from '#workers/dispatch-config.ts'
import { accountEnvironment } from '#workers/dispatch.ts'
import type { AccountReading, EffectiveQuota, ReadAccount } from './reading.ts'

export const QUOTA_RUN_MS = 15_000

export interface QuotaState {
  status?: string
  authStatus?: string
  stale?: boolean
}

interface ProviderQuota {
  provider: string
  plan?: string
  notSetUp?: boolean
  state?: QuotaState
  quotaSemantics?: { effectiveAvailability?: (EffectiveQuota & { scope?: string })[] }
  windows?: {
    label?: string
    percentRemaining?: number
    percentUsed?: number
    resetsAt?: string
  }[]
}

export const unusable = ({ state }: { state?: QuotaState }) =>
  state?.authStatus === 'unusable' || (!state?.authStatus && state?.status === 'auth_required')

export function quotaArgs({
  account,
  env,
  command,
}: {
  account: Account
  env: NodeJS.ProcessEnv
  command?: string
}): string[] {
  // A named login folder is read only through --profile-only;
  // a snapshot answers for every login and refuses it.
  const profileOnly = !command && Boolean(env[loginVariable({ provider: account.provider })]) && !env.QUOTA_AXI_SNAPSHOT

  return [
    ...(command ? [command] : []),
    '--provider',
    account.provider,
    ...(profileOnly ? ['--profile-only'] : []),
    '--no-credential-refresh',
    // Othrys keeps its own readings, so quota-axi never answers from an older one.
    '--max-age',
    '0',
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

// quota-axi exits 1 whenever a login is signed out or unhealthy, and still prints its full answer.
export const readQuotaAxi: ReadAccount = async ({ account }) => {
  const readAt = Date.now()
  const env = accountEnvironment({ account })
  const result = await runProcess({
    command: 'quota-axi',
    args: quotaArgs({
      account,
      env,
    }),
    env,
    timeout: QUOTA_RUN_MS,
  })
  const report = parsed({ stdout: result.stdout }) as { providers?: ProviderQuota[] } | undefined
  const row = report?.providers?.find(p => p.provider === account.provider)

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

  if (row.notSetUp || unusable({ state })) {
    auth = 'signed-out'
  } else if (state?.authStatus === 'usable' || state?.authStatus === 'expired_refreshable') {
    auth = 'usable'
  }

  return {
    auth,
    readAt,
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
    ...(!state?.stale ? { effective: row.quotaSemantics?.effectiveAvailability?.find(scope => scope.scope === 'all_models') } : {}),
  }
}
