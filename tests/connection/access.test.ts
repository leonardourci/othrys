// Runs for: apps/server/app, apps/server/connection, apps/server/store
// Holds: agent command notices, the page's token, socket, `/api/run`, image files and the pictures of a task's folder.
import { readEvents } from '#store/event-log.ts'
import { recoverOwnerCommands } from '#cli/confirmations.ts'
import { applyDecision } from '#store/decision.ts'
import { loadTitan } from '#store/store.ts'
import { withWriter, type Writer } from '#store/writer.ts'
import { titanEvent } from '#titan/titan.ts'
import { workerLine } from '../setup/worker-log.ts'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { taskFolder } from '../setup/task-folder.ts'
import { request, type IncomingHttpHeaders } from 'node:http'
import { dirname, join } from 'node:path'
import { brotliDecompressSync } from 'node:zlib'
import { beforeAll, expect, test } from 'vitest'
import { localToken } from '#app/server-state.ts'
import { openPage, startOthrys, until, type Othrys } from '../setup/othrys.ts'

let othrys: Othrys

const image = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea735819f0000000049454e44ae426082',
  'hex',
)

beforeAll(async () => {
  othrys = await startOthrys()
})

// A request exactly as given: fetch would normalize the path and drop a forged Host header.
const raw = ({
  path,
  headers = {},
}: {
  path: string
  headers?: Record<string, string>
}) => new Promise<{
  status: number
  body: string
}>((
  resolve,
  reject,
) => {
  const sent = request(
    {
      host: '127.0.0.1',
      port: othrys.port(),
      path,
      headers,
    },
    response => {
      let body = ''
      response.on(
        'data',
        chunk => body += String(chunk),
      )
      response.on(
        'end',
        () => resolve({
          status: response.statusCode!,
          body,
        }),
      )
    },
  )
  sent.once(
    'upgrade',
    (
      response,
      socket,
    ) => {
      socket.destroy()
      resolve({
        status: response.statusCode!,
        body: '',
      })
    },
  )
  sent.once(
    'error',
    reject,
  )
  sent.end()
})

const WEBSOCKET_UPGRADE = {
  connection: 'Upgrade',
  upgrade: 'websocket',
  'sec-websocket-version': '13',
  'sec-websocket-key': Buffer.from('othrys-test-key!').toString('base64'),
}

test(
  'a worker acts as itself: its worker line lands on its own task, and it can move its task with a notice',
  async () => {
    const titan = await othrys.titan()
    const folder = titan.folder({ name: 'app' })
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Fix the export',
        '--key',
        'export',
        '--folder',
        folder,
      ],
    })
    await titan.owner({
      args: [
        'task',
        'start',
        'export',
      ],
    })
    const worker = await titan.agent({ cwd: folder })
    expect(worker.env.OTHRYS_ACTOR).toMatch(/^worker:task-/)
    expect(worker.env.OTHRYS_HOME).toBe(process.env.OTHRYS_HOME)

    await workerLine({
      titan,
      key: 'export',
      line: 'note: Reproduced the bad export',
    })
    await until({
      what: 'the worker to be idle once its turn ends',
      check: async () => (await titan.task({ key: 'export' })).status === 'idle',
    })

    const other = await othrys.titan()
    const moved = await titan.as({ session: worker }).run({
      args: [
        'task',
        'move',
        'export',
        '--to-titan',
        other.id,
      ],
    })
    expect(moved.notices).toBeDefined()
    expect((await other.task({ key: 'export' })).worker).not.toContain('none:')
    expect((await fetch(`http://127.0.0.1:${othrys.port()}/titan/${titan.id}/health`)).status).toBe(200)
  },
)

test(
  'the page\'s socket and files need the local token, its commands stay on its own Titan, and only the Titan\'s own files are served',
  async () => {
    const titan = await othrys.titan()
    await expect(openPage({
      port: othrys.port(),
      titanId: titan.id,
      token: 'wrong-token',
    })).rejects.toThrow()

    const page = await titan.page()
    const elsewhere = await page.send({
      name: 'task',
      args: [
        'list',
        '--titan',
        'default',
      ],
    })
    expect(elsewhere).toMatchObject({
      type: 'error',
      code: 'VALIDATION_ERROR',
    })

    for (const name of [
      'restart',
      'push',
      'upgrade',
    ]) {
      expect(await page.send({
        name,
        args: [],
      })).toMatchObject({
        type: 'error',
        code: 'NOT_FOUND',
      })
    }

    page.close()

    const base = `http://127.0.0.1:${othrys.port()}/titan/${titan.id}`
    const unauthorized = await fetch(
      `${base}/attachments`,
      {
        method: 'POST',
        headers: { 'content-type': 'image/png' },
        body: image,
      },
    )
    expect(unauthorized.status).toBe(401)

    const stored = await fetch(
      `${base}/attachments`,
      {
        method: 'POST',
        headers: {
          'content-type': 'image/png',
          authorization: `Bearer ${localToken()}`,
        },
        body: image,
      },
    )
    expect(stored.status).toBe(200)
    const { path } = await stored.json() as { path: string }
    const name = path.split('/').at(-1)!

    const served = await fetch(`${base}/attachments/${name}?token=${localToken()}`)
    expect(served.status).toBe(200)
    expect(served.headers.get('content-type')).toBe('image/png')
    expect(Buffer.from(await served.arrayBuffer())).toEqual(image)
    expect((await fetch(`${base}/attachments/${name}`)).status).toBe(401)

    writeFileSync(
      join(
        dirname(dirname(path)),
        'beside.png',
      ),
      image,
    )

    for (const outside of [
      '../beside.png',
      '%2e%2e%2fbeside.png',
    ]) {
      expect((await raw({ path: `/titan/${titan.id}/attachments/${outside}?token=${localToken()}` })).status).not.toBe(200)
    }

    const forged = await raw({
      path: `/titan/${titan.id}/health`,
      headers: { host: 'attacker.example' },
    })
    expect(forged.status).toBe(403)
  },
)

test(
  'an image outside the Titan\'s folder and the documents is never served, whether asked for through .. or through a linked folder',
  async () => {
    const titan = await othrys.titan()
    const home = join(
      process.env.OTHRYS_HOME!,
      'titans',
      titan.id,
    )
    const token = localToken()
    mkdirSync(
      join(
        home,
        'copies',
        'app',
      ),
      { recursive: true },
    )
    writeFileSync(
      join(
        home,
        'copies',
        'app',
        'logo.png',
      ),
      image,
    )
    // Two real images beside the Titan's folder: one at the home's root, one in a folder a copy links to.
    writeFileSync(
      join(
        process.env.OTHRYS_HOME!,
        'outside.png',
      ),
      image,
    )
    const elsewhere = join(
      process.env.OTHRYS_HOME!,
      `${titan.id}-elsewhere`,
    )
    mkdirSync(elsewhere)
    writeFileSync(
      join(
        elsewhere,
        'secret.png',
      ),
      image,
    )
    symlinkSync(
      elsewhere,
      join(
        home,
        'copies',
        'linked',
      ),
    )

    const documents = join(
      process.env.OTHRYS_HOME!,
      'documents',
    )
    mkdirSync(
      documents,
      { recursive: true },
    )
    writeFileSync(
      join(
        documents,
        'shot.png',
      ),
      image,
    )
    symlinkSync(
      elsewhere,
      join(
        documents,
        'linked',
      ),
    )

    for (const inside of [
      `/titan/${titan.id}/copies/app/logo.png?token=${token}`,
      `/titan/${titan.id}/documents/shot.png?token=${token}`,
    ]) {
      expect(
        (await raw({ path: inside })).status,
        inside,
      ).toBe(200)
    }

    for (const outside of [
      `/titan/${titan.id}/documents/../outside.png?token=${token}`,
      `/titan/${titan.id}/documents/linked/secret.png?token=${token}`,
      `/titan/${titan.id}/copies/../../../outside.png?token=${token}`,
      `/titan/${titan.id}/copies/app/../../../../outside.png?token=${token}`,
      `/titan/${titan.id}/copies/linked/secret.png?token=${token}`,
    ]) {
      expect(
        (await raw({ path: outside })).status,
        outside,
      ).toBe(404)
    }
  },
)

test(
  'a picture in a task\'s documents and pictures folders is served to its own Titan only, and nothing else of that folder',
  async () => {
    const titan = await othrys.titan()
    const other = await othrys.titan()
    await titan.owner({
      args: [
        'task',
        'create',
        '--no-start',
        '--title',
        'Has pictures',
        '--key',
        'pictured',
      ],
    })
    const task = (await titan.task({ key: 'pictured' })).id as string
    const folder = taskFolder({ task })

    for (const name of [
      'documents',
      'pictures',
      'outputs',
    ]) {
      mkdirSync(
        join(
          folder,
          name,
        ),
        { recursive: true },
      )
      writeFileSync(
        join(
          folder,
          name,
          'shot.png',
        ),
        image,
      )
    }

    symlinkSync(
      join(
        folder,
        'outputs',
      ),
      join(
        folder,
        'pictures',
        'linked',
      ),
    )
    const token = localToken()
    const status = async ({
      titanId = titan.id,
      file,
      query = `?token=${token}`,
      headers,
    }: {
      titanId?: string
      file: string
      query?: string
      headers?: Record<string, string>
    }) => (await raw({
      path: `/titan/${titanId}/tasks/${file}${query}`,
      headers,
    })).status

    expect(await status({ file: `${task}/pictures/shot.png` })).toBe(200)
    expect(await status({ file: `${task}/documents/shot.png` })).toBe(200)

    for (const refused of [
      { file: `${task}/outputs/shot.png` },
      { file: `${task}/pictures/../outputs/shot.png` },
      { file: `${task}/pictures/linked/shot.png` },
      { file: `${task}/pictures/missing.png` },
      { file: 'task-unknown/pictures/shot.png' },
      {
        file: `${task}/pictures/shot.png`,
        titanId: other.id,
      },
    ]) {
      expect(
        await status(refused),
        JSON.stringify(refused),
      ).not.toBe(200)
    }

    expect(await status({
      file: `${task}/pictures/shot.png`,
      query: '',
    })).toBe(401)
    const address = `http://127.0.0.1:${othrys.port()}/titan/${titan.id}/tasks/${task}/pictures/shot.png?token=${token}`
    const version = (await fetch(address)).headers.get('etag')!
    expect((await fetch(
      address,
      { headers: { 'if-none-match': version } },
    )).status).toBe(304)
  },
)

test(
  'a command line posted to /api/run needs the local token and writes nothing without it',
  async () => {
    const titan = await othrys.titan()
    const run = ({ authorization }: { authorization?: string } = {}) => fetch(
      `http://127.0.0.1:${othrys.port()}/api/run`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...authorization ? { authorization } : {},
        },
        body: JSON.stringify({
          argv: [
            'task',
            'create',
            '--title',
            'Unauthorized',
            '--key',
            'unauthorized',
            '--titan',
            titan.id,
          ],
          cwd: process.cwd(),
          env: {},
        }),
      },
    )

    for (const authorization of [
      undefined,
      'Bearer wrong-token',
    ]) {
      const response = await run({ authorization })
      expect(response.status).toBe(401)
      expect(await response.json()).toMatchObject({ code: 'UNAUTHORIZED' })
    }

    expect((await titan.ownerRefused({
      args: [
        'task',
        'show',
        'unauthorized',
      ],
    })).code).toBe('NOT_FOUND')
    expect((await run({ authorization: `Bearer ${localToken()}` })).status).toBe(200)
    expect((await titan.owner({
      args: [
        'task',
        'show',
        'unauthorized',
      ],
    })).task.title).toBe('Unauthorized')
  },
)

test(
  'a saved command approval runs once without another confirmation or progress history',
  async () => {
    const id = 'legacy-approval'
    await withWriter({
      titanId: id,
      create: true,
      fn: ({ writer }) => {
        writer.append({
          event: {
            v: 1,
            seq: 1,
            id: 'saved-proposal',
            at: '2026-01-01T00:00:00Z',
            actor: 'titan',
            cardId: '$titan',
            type: 'titan.dispatch-proposed',
            data: {
              token: 'saved-command',
              kind: 'command',
              shared: false,
              before: 'old-context',
              value: JSON.stringify({
                name: 'task',
                args: [
                  'create',
                  '--no-start',
                  '--title',
                  'Saved command task',
                  '--key',
                  'saved-command-task',
                ],
                cwd: process.cwd(),
              }),
              summary: 'Create the saved task',
            },
          },
        })
      },
    })
    const titan = await othrys.titan({
      id,
      create: false,
    })
    const result = await titan.owner({
      args: [
        'approval',
        'confirm',
        'saved-command',
        '--event-id',
        'confirm-saved-command',
      ],
    })
    expect(result.state).toBe('confirmed')
    expect(result.notices).toContainEqual(expect.objectContaining({ reason: expect.stringContaining('target changed') }))
    const progress = readEvents({
      titanId: id,
      types: ['titan.dispatch-progress'],
    }).map(event => ({ status: event.type === 'titan.dispatch-progress' ? event.data.status : undefined }))
    expect(progress).toEqual([])
    expect((await titan.task({ key: 'saved-command-task' })).title).toBe('Saved command task')
    expect(await titan.owner({
      args: [
        'approval',
        'confirm',
        'saved-command',
        '--event-id',
        'confirm-saved-command',
      ],
    })).toMatchObject({ event: 'none: proposal already resolved or missing' })
  },
)

test(
  'an approval that a stop of the server cut reads failed after the start, but not one that finished meanwhile',
  async () => {
    const titan = await othrys.titan()
    const progress = ({
      token,
      status,
    }: {
      token: string
      status: 'applying' | 'failed'
    }) => ({ writer }: { writer: Writer }) => applyDecision({
      writer,
      decision: titanEvent({
        state: writer.state,
        cardId: '$titan',
        meta: {
          at: '2026-01-05T10:00:00Z',
          actor: 'cli',
        },
        change: {
          type: 'titan.dispatch-progress',
          data: {
            token,
            status,
            ...(status === 'failed' ? { error: 'Refused by the command itself' } : {}),
          },
        },
      }),
    })

    for (const token of [
      'cut',
      'finished-meanwhile',
    ]) {
      await withWriter({
        titanId: titan.id,
        fn: ({ writer }) => {
          applyDecision({
            writer,
            decision: titanEvent({
              state: writer.state,
              cardId: '$titan',
              meta: {
                at: '2026-01-05T10:00:00Z',
                actor: 'titan',
              },
              change: {
                type: 'titan.dispatch-proposed',
                data: {
                  token,
                  kind: 'command',
                  shared: false,
                  before: '',
                  value: '{}',
                  summary: `The ${token} approval`,
                },
              },
            }),
          })
          progress({
            token,
            status: 'applying',
          })({ writer })
        },
      })
    }

    const errorOf = ({ token }: { token: string }) => {
      const { dispatchProposals } = loadTitan({ titanId: titan.id }).state

      return dispatchProposals?.find(proposal => proposal.token === token)?.error
    }

    const finishWhileRecoveryWaits = withWriter({
      titanId: titan.id,
      fn: progress({
        token: 'finished-meanwhile',
        status: 'failed',
      }),
    })
    const recovery = recoverOwnerCommands({ titanId: titan.id })
    await Promise.all([
      finishWhileRecoveryWaits,
      recovery,
    ])
    expect(errorOf({ token: 'finished-meanwhile' })).toBe('Refused by the command itself')
    expect(errorOf({ token: 'cut' })).toContain('The server stopped before recording the result')

    await withWriter({
      titanId: titan.id,
      fn: progress({
        token: 'cut',
        status: 'applying',
      }),
    })
    expect(errorOf({ token: 'cut' })).toBeUndefined()
    await othrys.restart({ restored: titan })
    await until({
      what: 'the cut approval to read failed after the start',
      check: () => errorOf({ token: 'cut' })?.includes('The server stopped before recording the result'),
    })
  },
)

test(
  'a saved non-removal approval keeps the child revision-conflict refusal code',
  async () => {
    const id = 'stale-command-approval'
    await withWriter({
      titanId: id,
      create: true,
      fn: ({ writer }) => {
        writer.append({
          event: {
            v: 1,
            seq: 1,
            id: 'stale-proposal',
            at: '2026-01-01T00:00:00Z',
            actor: 'titan',
            cardId: '$titan',
            type: 'titan.dispatch-proposed',
            data: {
              token: 'stale-command',
              kind: 'command',
              shared: false,
              before: 'old-context',
              value: JSON.stringify({
                name: 'titan',
                args: [
                  'set',
                  '--name',
                  'Stale name',
                  '--if-revision',
                  '0',
                ],
                cwd: process.cwd(),
              }),
              summary: 'Rename the Titan',
            },
          },
        })
      },
    })
    const titan = await othrys.titan({
      id,
      create: false,
    })
    await titan.owner({
      args: [
        'titan',
        'set',
        '--name',
        'Current name',
      ],
    })
    const result = await titan.ownerRefused({
      args: [
        'approval',
        'confirm',
        'stale-command',
      ],
    })
    expect(result.code).toBe('REVISION_CONFLICT')
    expect((await titan.owner({
      args: [
        'titan',
        'show',
      ],
    })).titan.name).toBe('Current name')
    expect(readEvents({
      titanId: id,
      types: ['titan.dispatch-progress'],
    }).map(event => ({ status: event.type === 'titan.dispatch-progress' ? event.data.status : undefined }))).toEqual([])
  },
)

test(
  'a host name in allowedHosts opens the page and its socket as Host and https Origin, while other names, plain http and other origins stay refused',
  async () => {
    const titan = await othrys.titan()
    const name = 'othrys.example.ts.net'
    const page = `/titan/${titan.id}/`
    const proxied = {
      host: name,
      origin: `https://${name}`,
    }
    const setHosts = ({ hosts }: { hosts: string[] }) => titan.owner({
      args: [
        'settings',
        'set',
        '--json',
        JSON.stringify({ allowedHosts: hosts }),
      ],
    })

    expect((await raw({
      path: page,
      headers: proxied,
    })).status).toBe(403)

    await setHosts({ hosts: [name] })
    const opened = await until({
      what: 'the server to accept the allowed host',
      check: async () => {
        const response = await raw({
          path: page,
          headers: proxied,
        })

        return response.status === 200 && response
      },
    })
    const token = /<meta name="othrys-token" content="([^"]+)"/.exec(opened.body)?.[1]
    expect(token).toBe(localToken())

    expect((await raw({
      path: `${page}ws?token=${token}`,
      headers: {
        ...proxied,
        ...WEBSOCKET_UPGRADE,
      },
    })).status).toBe(101)
    expect((await raw({
      path: `${page}ws?token=wrong`,
      headers: {
        ...proxied,
        ...WEBSOCKET_UPGRADE,
      },
    })).status).toBe(401)

    for (const headers of [
      { host: 'other.example.ts.net' },
      {
        host: name,
        origin: `http://${name}`,
      },
      {
        host: name,
        origin: 'https://attacker.example',
      },
    ] as Record<string, string>[]) {
      expect((await raw({
        path: page,
        headers,
      })).status).toBe(403)
    }

    expect((await titan.ownerRefused({
      args: [
        'settings',
        'set',
        '--json',
        JSON.stringify({ allowedHosts: [`https://${name}`] }),
      ],
    })).code).toBe('VALIDATION_ERROR')

    await setHosts({ hosts: [] })
    await until({
      what: 'the server to refuse the removed host again',
      check: async () => (await raw({
        path: page,
        headers: proxied,
      })).status === 403,
    })
  },
)

test(
  'the page links a web app manifest whose start URL is in scope and whose any and maskable icons are served',
  async () => {
    const titan = await othrys.titan()
    const base = `http://127.0.0.1:${othrys.port()}`
    const html = await (await fetch(`${base}/titan/${titan.id}/`)).text()
    const link = /<link rel="manifest" href="([^"]+)"/.exec(html)?.[1]
    expect(link).toBeDefined()

    const response = await fetch(new URL(
      link!,
      base,
    ))
    expect(response.headers.get('content-type')).toBe('application/manifest+json')
    expect(response.headers.get('cache-control')).toBe('public, max-age=86400')
    const manifest = await response.json() as {
      start_url: string
      scope: string
      display: string
      icons: {
        src: string
        sizes: string
        purpose: string
      }[]
    }
    expect(manifest.start_url.startsWith(manifest.scope)).toBe(true)
    expect(manifest.display).toBe('standalone')
    expect(new Set(manifest.icons.map(icon => icon.purpose))).toEqual(new Set([
      'any',
      'maskable',
    ]))

    for (const icon of manifest.icons) {
      const image = await fetch(
        new URL(
          icon.src,
          base,
        ),
        { headers: { 'accept-encoding': 'br' } },
      )
      expect(image.status).toBe(200)
      expect(image.headers.get('content-type')).toBe('image/png')
      expect(image.headers.get('content-encoding')).toBeNull()
    }

    expect(manifest.icons.map(icon => icon.sizes)).toEqual(expect.arrayContaining([
      '192x192',
      '512x512',
    ]))
  },
)

test(
  'the page script is cached and uses Brotli when the browser accepts it',
  async () => {
    const titan = await othrys.titan()
    const page = await fetch(`http://127.0.0.1:${othrys.port()}/titan/${titan.id}/`)
    expect(page.headers.get('cache-control')).toBe('no-store')
    const html = await page.text()
    const script = /<script type="module" crossorigin src="([^"]+)"/.exec(html)?.[1]

    if (!script) {
      throw new Error('The page did not link to its script')
    }

    expect((await raw({ path: `${script}.br` })).status).toBe(404)

    const download = ({ acceptEncoding }: { acceptEncoding: string }) => new Promise<{
      headers: IncomingHttpHeaders
      body: Buffer
    }>((
      resolve,
      reject,
    ) => {
      request(
        {
          host: '127.0.0.1',
          port: othrys.port(),
          path: script,
          headers: { 'accept-encoding': acceptEncoding },
        },
        response => {
          const chunks: Buffer[] = []
          response.once(
            'error',
            reject,
          )
          response.on(
            'data',
            (chunk: Buffer) => chunks.push(chunk),
          )
          response.on(
            'end',
            () => resolve({
              headers: response.headers,
              body: Buffer.concat(chunks),
            }),
          )
        },
      ).once(
        'error',
        reject,
      )
        .end()
    })
    const plain = await download({ acceptEncoding: 'identity' })
    const compressed = await download({ acceptEncoding: 'gzip, deflate, BR;q=0.5' })
    const wildcard = await download({ acceptEncoding: '*' })
    const refused = await download({ acceptEncoding: '*, br;q=0' })

    expect(plain.headers['content-encoding']).toBeUndefined()
    expect(refused.headers['content-encoding']).toBeUndefined()
    expect(refused.body).toEqual(plain.body)
    expect(compressed.headers['content-encoding']).toBe('br')
    expect(wildcard.headers['content-encoding']).toBe('br')
    expect(brotliDecompressSync(compressed.body)).toEqual(plain.body)
    expect(compressed.body.length).toBeLessThan(plain.body.length)

    for (const { headers } of [
      plain,
      compressed,
    ]) {
      expect(headers['cache-control']).toBe('public, max-age=31536000, immutable')
      expect(headers.vary).toBe('accept-encoding')
    }
  },
)
