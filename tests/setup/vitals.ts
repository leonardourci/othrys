import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import { readBody } from '#core/server-http.ts'

const recorded = ({ name }: { name: string }) => JSON.parse(readFileSync(
  join(
    import.meta.dirname,
    'fixtures/vitals',
    `${name}.json`,
  ),
  'utf8',
)) as Record<string, unknown>

// Stands in for othrys-vitals with answers the real program gave.
export async function fakeVitals({ history = 'history' }: { history?: 'history' | 'history-before-pages' } = {}) {
  const asked: string[] = []
  let name = 'studio'
  let awake = true

  const server = createServer(async (
    req,
    res,
  ) => {
    asked.push(`${req.method} ${req.url}`)

    if (!awake) {
      req.destroy()

      return
    }

    const answer = ({
      status = 200,
      body,
    }: {
      status?: number
      body: unknown
    }) => res.writeHead(
      status,
      { 'content-type': 'application/json; charset=utf-8' },
    ).end(JSON.stringify(body))

    if (req.method === 'PUT') {
      const { name: given } = await readBody({ req }) as { name: string | null }

      if (given && given.length > 60) {
        return answer({
          status: 400,
          body: { error: 'A name has at most 60 characters.' },
        })
      }

      name = given ?? 'studio'

      return answer({
        body: {
          name,
          computer: 'studio',
        },
      })
    }

    return answer({
      body: {
        ...recorded({ name: req.url?.startsWith('/v1/history') ? history : 'now' }),
        name,
      },
    })
  })
  await new Promise<void>(resolve => server.listen(
    0,
    '127.0.0.1',
    resolve,
  ))
  onTestFinished(() => {
    server.closeAllConnections()
    server.close()
  })

  return {
    address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    asked,
    sleep: () => {
      awake = false
    },
    wake: () => {
      awake = true
    },
  }
}
