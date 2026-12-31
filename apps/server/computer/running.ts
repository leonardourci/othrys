import { createHmac, timingSafeEqual } from 'node:crypto'
import { localToken } from '#app/server-state.ts'
import type { McpServer } from '#agents/provider.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { ComputerService } from './computer.service.ts'
import { driverInstalled, driverRunsHere } from './driver.ts'
import { COMPUTER_KEY, COMPUTER_SERVER, type ComputerUse } from './model.ts'
import { computerOn } from './settings.ts'

export const COMPUTER_PATH = /^\/api\/computer\/([^/]+)\/([^/]+)$/

// KEEP: Every address this Othrys was reached at, so a window that shows it is known.
export const ownAddresses = new Set<string>()

export const runningComputer = {
  service: undefined as ComputerService | undefined,
  url: undefined as string | undefined,
}

export const computerUses = (): Record<string, ComputerUse> => Object.fromEntries(
  (runningComputer.service?.uses() ?? []).map(use => [
    `${use.titanId}/${use.task}`,
    use,
  ]),
)

interface Place {
  titanId: string
  task: string
}

const keyOf = ({
  titanId,
  task,
}: Place) => createHmac(
  'sha256',
  localToken(),
).update(`computer/${titanId}/${task}`)
  .digest('hex')

export function holdsKey({
  authorization = '',
  ...place
}: Place & { authorization?: string }): boolean {
  const given = Buffer.from(authorization.replace(
    /^Bearer /,
    '',
  ))
  const key = Buffer.from(keyOf(place))

  return given.length === key.length && timingSafeEqual(
    given,
    key,
  )
}

export function computerFor({
  titanId,
  task,
}: {
  titanId: string
  task?: string
}): {
  server: McpServer
  env: NodeJS.ProcessEnv
} | undefined {
  const { url } = runningComputer
  const ready = url && driverRunsHere() && driverInstalled()

  if (!ready || !task || task === TITAN_CARD || !computerOn({ titanId })) {
    return undefined
  }

  const place = {
    titanId,
    task,
  }

  return {
    server: {
      name: COMPUTER_SERVER,
      url: `${url}/api/computer/${encodeURIComponent(titanId)}/${encodeURIComponent(task)}`,
      keyVariable: COMPUTER_KEY,
    },
    env: { [COMPUTER_KEY]: keyOf(place) },
  }
}
