import { setTimeout as sleep } from 'node:timers/promises'
import { readHomeServer } from '#core/server-state.ts'
import { remoteAccess } from '#setup/tailscale.ts'
import { TitanError } from '#store/errors.ts'
import type { RemoteInstall } from './model.ts'
import { installOverSsh } from './over-ssh.ts'

const ANSWERS_WITHIN_MS = 20_000
const ASK_AGAIN_MS = 500

const installs = new Map<string, {
  state: RemoteInstall
  add(): Promise<unknown>
}>()

export async function joinWhenAwaited({ address }: { address: string }): Promise<void> {
  const awaited = installs.get(address)

  if (!awaited?.state.line) {
    return
  }

  try {
    await awaited.add()
    installs.delete(address)
  } catch {
    // Nobody pasted the line there yet; the next look asks again.
  }
}

export const joinAwaited = () => Promise.all([...installs.keys()]
  .map(address => joinWhenAwaited({ address })))

export const remoteInstall = ({ address }: { address: string }) => installs.get(address)?.state

async function pastedLine({ windows }: { windows: boolean }): Promise<string | undefined> {
  const server = await readHomeServer()
  const link = server ? (await remoteAccess({ port: server.port })).link : undefined

  if (!link) {
    return undefined
  }

  return windows ? `irm ${link}vitals | iex` : `curl -fsS ${link}vitals | sh`
}

async function addOnceItAnswers({ add }: { add(): Promise<unknown> }): Promise<void> {
  const until = Date.now() + ANSWERS_WITHIN_MS

  for (;;) {
    try {
      await add()

      return
    } catch (error) {
      if (Date.now() > until) {
        throw error
      }

      await sleep(ASK_AGAIN_MS)
    }
  }
}

export async function installRemotely({
  address,
  host,
  windows,
  user,
  add,
}: {
  address: string
  host: string
  windows: boolean
  user?: string
  add(): Promise<unknown>
}): Promise<{
  installed: boolean
  asksUser?: boolean
  line?: string
}> {
  if (installs.get(address)?.state.step) {
    throw new TitanError({
      message: `othrys-vitals is being installed on ${host}`,
      code: 'CONFLICT',
    })
  }

  const show = ({ state }: { state: RemoteInstall }) => installs.set(
    address,
    {
      state,
      add,
    },
  )
  show({ state: { step: 'copy' } })

  try {
    // Windows ends what ssh started together with the connection, so there only the line lasts.
    const refusal = windows ? 'closed' : await installOverSsh({
      host,
      user,
      onStep: ({ step }) => show({ state: { step } }),
    })

    if (!refusal) {
      show({ state: { step: 'share' } })
      await addOnceItAnswers({ add })
      installs.delete(address)

      return { installed: true }
    }

    const line = await pastedLine({ windows })
    const asksUser = refusal === 'user'

    if (!line && !asksUser) {
      throw new TitanError({
        message: `this Othrys has no address on Tailscale from which ${host} could fetch othrys-vitals`,
        code: 'MACHINE_UNREACHABLE',
        help: ['Run `othrys setup remote` to see what is missing'],
      })
    }

    const state = {
      asksUser,
      line,
    }
    show({ state })

    return {
      installed: false,
      ...state,
    }
  } catch (error) {
    show({ state: { problem: error instanceof Error ? error.message : String(error) } })

    throw error
  }
}
