import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { runProcess } from '#app/run-process.ts'
import { loginFolder, type Account } from './dispatch-config.ts'
import { accountEnvironment } from './dispatch.ts'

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
  if (account.provider === 'pi') {
    const signedIn = existsSync(join(
      loginFolder({ account }),
      'auth.json',
    ))

    return signedIn ? 'signed-in' : 'signed-out'
  }

  if (account.provider === 'agent') {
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

  if (result.error || result.status === null) {
    return undefined
  }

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

  const codexSaysNotLoggedIn = /not logged in/i.test(`${result.stdout}${result.stderr}`)

  return codexSaysNotLoggedIn ? 'signed-out' : undefined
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

  if (checks.some(result => result.error || result.status !== 0 && result.status !== 1)) {
    return undefined
  }

  return checks.every(result => result.status === 0)
}
