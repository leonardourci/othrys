import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test } from 'vitest'
import { infoPath } from '#core/server-state.ts'
import { operation, parsed, startOthrys, type Othrys } from './setup/othrys.ts'
import { editSettings } from './setup/settings-file.ts'

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

const NAME = 'studio.tail1234.ts.net'

// A `tailscale` that only answers the two read-only commands from files; any other call fails the test.
function fakeTailscale({
  status,
  serve,
}: {
  status: unknown
  serve: unknown
}) {
  const folder = mkdtempSync(join(
    tmpdir(),
    'ts-',
  ))
  writeFileSync(
    join(
      folder,
      'status.json',
    ),
    JSON.stringify(status),
  )
  writeFileSync(
    join(
      folder,
      'serve.json',
    ),
    JSON.stringify(serve),
  )
  const script = join(
    folder,
    'tailscale',
  )
  writeFileSync(
    script,
    `#!/bin/sh\ncase "$*" in\n"status --json") cat "${folder}/status.json";;\n"serve status --json") cat "${folder}/serve.json";;\n*) echo "unexpected: $*" >&2; exit 78;;\nesac\n`,
  )
  chmodSync(
    script,
    0o755,
  )
  const path = process.env.PATH
  process.env.PATH = `${folder}:${path}`
  onTestFinished(() => {
    process.env.PATH = path
  })
}

const running = {
  BackendState: 'Running',
  Self: { DNSName: `${NAME}.` },
}
const serving = ({
  port,
  funnel = false,
}: {
  port: number
  funnel?: boolean
}) => ({
  Web: { [`${NAME}:443`]: { Handlers: { '/': { Proxy: `http://127.0.0.1:${port}` } } } },
  ...funnel ? { AllowFunnel: { [`${NAME}:443`]: true } } : {},
})

const remote = async ({ titanId }: { titanId: string }) => {
  const output = parsed(await operation({
    env: process.env,
    args: [
      'setup',
      'remote',
      '--titan',
      titanId,
    ],
  }))

  return output.remote as Record<string, unknown>
}

const check = async ({ titanId }: { titanId: string }) => ((parsed(await operation({
  env: process.env,
  args: [
    'setup',
    'check',
    '--titan',
    titanId,
  ],
})).missing ?? []) as {
  name: string
  missing: string
}[]).filter(item => item.name === 'remote-access')

test(
  'Othrys reports one verified link once Serve reaches it and the name is allowed, and names each part that is wrong before that',
  async () => {
    const titan = await othrys.titan()
    const { port } = JSON.parse(readFileSync(
      infoPath(),
      'utf8',
    )) as { port: number }
    editSettings({
      change: ({ document }) => {
        document.global.allowedHosts = []
      },
    })

    fakeTailscale({
      status: running,
      serve: {},
    })
    expect(await remote({ titanId: titan.id })).toMatchObject({
      route: 'free',
      name: NAME,
    })
    expect((await check({ titanId: titan.id }))[0].missing).toContain('does not answer')

    fakeTailscale({
      status: running,
      serve: serving({ port }),
    })
    expect(await remote({ titanId: titan.id })).not.toHaveProperty('link')
    expect((await check({ titanId: titan.id }))[0].missing).toContain('allowedHosts')

    editSettings({
      change: ({ document }) => {
        document.global.allowedHosts = [NAME]
      },
    })
    expect(await remote({ titanId: titan.id })).toMatchObject({ link: `https://${NAME}/` })
    expect(await check({ titanId: titan.id })).toEqual([])

    fakeTailscale({
      status: running,
      serve: serving({
        port,
        funnel: true,
      }),
    })
    expect(await remote({ titanId: titan.id })).not.toHaveProperty('link')
    expect((await check({ titanId: titan.id }))[0].missing).toContain('Funnel')

    fakeTailscale({
      status: running,
      serve: serving({ port: port + 1 }),
    })
    expect((await check({ titanId: titan.id }))[0].missing).toContain('something other than Othrys')

    fakeTailscale({
      status: { BackendState: 'NeedsLogin' },
      serve: {},
    })
    expect((await check({ titanId: titan.id }))[0].missing).toContain('signed out')
  },
)

test(
  'a computer without Tailscale gets no remote-access row',
  async () => {
    const titan = await othrys.titan()
    expect(await remote({ titanId: titan.id })).toEqual({ tailscale: 'missing' })
    expect(await check({ titanId: titan.id })).toEqual([])
  },
)
