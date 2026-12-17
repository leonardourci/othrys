import type { Writable } from 'node:stream'
import { hostname } from 'node:os'
import { parse } from '#core/cli-support.ts'
import { TitanError } from '#store/errors.ts'
import { installedVersion } from '#cli/version.ts'
import { runRunner } from './process.ts'

const HUB_ADDRESS = /^(.+):(\d{1,5})$/
const MAX_PORT = 65535

export async function runner({
  args,
  stdout,
  json,
}: {
  args: string[]
  stdout: Writable
  json: boolean
}): Promise<Record<string, unknown>> {
  const { values } = parse({
    args: args.slice(1),
    options: {
      hub: { type: 'string' },
      name: { type: 'string' },
    },
    positionals: 0,
  })
  const hub = HUB_ADDRESS.exec((values.hub as string | undefined) ?? '')
  const port = Number(hub?.[2])
  const validPort = port >= 1 && port <= MAX_PORT

  if (args[0] !== 'start' || !hub || !validPort) {
    throw new TitanError({
      message: 'usage: othrys runner start --hub <host:port> [--name <runner>]',
      code: 'VALIDATION_ERROR',
    })
  }

  const name = (values.name as string | undefined) ?? hostname()
  const controller = new AbortController()

  for (const signal of [
    'SIGINT',
    'SIGTERM',
  ] as const) {
    process.once(
      signal,
      () => controller.abort(),
    )
  }

  stdout.write(json ? `${JSON.stringify({
    runner: 'running',
    name,
    hub: values.hub,
  })}\n` : `runner: running\nname: ${name}\nhub: ${values.hub}\n`)
  await runRunner({
    host: hub[1],
    port,
    runner: name,
    version: installedVersion(),
    signal: controller.signal,
  })

  return { runner: 'stopped' }
}
