import { runProcess } from '#core/run-process.ts'
import type { Account } from '#workers/dispatch-config.ts'
import { accountEnvironment } from '#workers/dispatch.ts'

const STATUS_RUN_MS = 15_000

function parsed({ stdout }: { stdout: string }): unknown {
  try {
    return JSON.parse(stdout)
  } catch {
    return undefined
  }
}

export type LoginStatus = 'signed-in' | 'signed-out'

const run = ({
  account,
  command,
  args,
}: {
  account: Account
  command: string
  args: string[]
}) => runProcess({
  command,
  args,
  env: accountEnvironment({ account }),
  timeout: STATUS_RUN_MS,
})

export async function loginStatus({
  account,
}: {
  account: Account
}): Promise<LoginStatus | undefined> {
  if (account.provider !== 'claude' && account.provider !== 'codex') {
    return undefined
  }

  const result = await run({
    account,
    command: account.provider,
    args: account.provider === 'claude' ? [
      'auth',
      'status',
      '--json',
    ] : [
      'login',
      'status',
    ],
  })

  if (account.provider === 'claude') {
    const answer = parsed({ stdout: result.stdout }) as { loggedIn?: unknown } | undefined
    const loggedIn = answer?.loggedIn

    if (typeof loggedIn !== 'boolean') {
      return undefined
    }

    return loggedIn ? 'signed-in' : 'signed-out'
  }

  if (result.status === 0) {
    return 'signed-in'
  }

  // Only the CLI's own answer counts: a crash or a missing command is a read that failed, not a sign-out.
  return /not logged in/i.test(`${result.stdout}${result.stderr}`) ? 'signed-out' : undefined
}

export async function piReady({
  account,
  providers,
}: {
  account: Account
  providers: string[]
}): Promise<boolean | undefined> {
  const checks = await Promise.all(providers.map(provider => run({
    account,
    command: 'pi',
    args: [
      'auth',
      'check',
      '--provider',
      provider,
      '--json',
      '--no-refresh',
    ],
  })))

  // pi auth check exits 0 when ready and 1 when not; any other ending is no answer.
  if (checks.some(result => result.error || result.status !== 0 && result.status !== 1)) {
    return undefined
  }

  return checks.every(result => result.status === 0)
}
