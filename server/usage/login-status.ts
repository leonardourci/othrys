import { runProcess } from '#core/run-process.ts'
import type { Account } from '#workers/dispatch-config.ts'
import { accountEnvironment } from '#workers/dispatch.ts'

const STATUS_RUN_MS = 15_000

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

// The harness's own CLI says whether its folder is signed in; undefined when the CLI is missing or does not answer.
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

  if (result.status === null || result.error) {
    return undefined
  }

  return result.status === 0 ? 'signed-in' : 'signed-out'
}

// Pi signs in per model provider: ready only when every provider its models use is.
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

  if (checks.some(result => result.status === null || result.error)) {
    return undefined
  }

  return checks.every(result => result.status === 0)
}
