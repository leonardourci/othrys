import { createServer, type RequestListener } from 'node:http'
import { installedVersion } from '#cli/version.ts'
import { SETTINGS_ROUTE, allowedRequest, pageRoute, requestUrl, TITAN_PATH } from '#connection/server-transport.ts'
import { bearer, buildId, reply, replyCompressed, serveStatic } from '#connection/server-http.ts'
import { localToken, titanIdentity } from '#app/server-state.ts'
import { readSettings } from '#settings/store.ts'
import { TITAN_ID } from '#titan/identity.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { localSocket } from '#store/local-socket.ts'
import { readSavedHome, savedPage } from './saved-page.ts'

export async function listenWhileStarting({
  port,
  socket,
  titanId,
  pageServed,
}: {
  port: number
  socket?: string
  titanId: string
  pageServed(): void
}) {
  const hosts = new Set<string>()
  const origins = new Set<string>()
  let starting = true
  let waitsFor: string | undefined
  let saved: Promise<Awaited<ReturnType<typeof readSavedHome>>> | undefined

  // eslint-disable-next-line othrys/object-params -- Node owns the request listener signature.
  const request: RequestListener = async (
    req,
    res,
  ) => {
    try {
      if (!allowedRequest({
        host: req.headers.host,
        origin: req.headers.origin,
        hosts,
        origins,
        allowedHosts: readSettings().settings.allowedHosts,
      })) {
        return reply({
          res,
          status: 403,
          body: {
            error: 'origin or host not allowed',
            code: 'FORBIDDEN',
          },
        })
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return reply({
          res,
          status: 503,
          body: {
            error: 'Othrys is starting. Saved data is read-only.',
            code: 'STARTING',
          },
        })
      }

      const url = requestUrl({ url: req.url })

      if (url.pathname === '/health') {
        return reply({
          res,
          status: 200,
          body: {
            pid: process.pid,
            build: buildId(),
            version: installedVersion(),
            ready: false,
            titans: [],
            skipped: {},
            midTurn: false,
          },
        })
      }

      if (url.pathname === '/api/startup') {
        if (!bearer({ req })) {
          return reply({
            res,
            status: 401,
            body: {
              error: 'missing or wrong token',
              code: 'UNAUTHORIZED',
            },
          })
        }

        const scope = url.searchParams.get('scope') ?? titanId
        let args: unknown

        try {
          args = JSON.parse(url.searchParams.get('page') ?? '[]')
        } catch {
          return reply({
            res,
            status: 400,
            body: {
              error: 'page must be JSON',
              code: 'VALIDATION_ERROR',
            },
          })
        }

        const cards = Array.isArray(args) ? args.filter((
          item,
          index,
        ) =>
          typeof item === 'string' && args[index - 1] === '--card') : []

        if (!saved) {
          saved = readSavedHome()
        }

        const projection = saved
        let savedHome: Awaited<typeof projection>

        try {
          savedHome = await projection
        } catch (error) {
          if (saved === projection) {
            saved = undefined
          }

          throw error
        }

        if (!starting) {
          return reply({
            res,
            status: 200,
            body: { starting: false },
          })
        }

        res.setHeader(
          'cache-control',
          'no-store',
        )

        return await replyCompressed({
          req,
          res,
          status: 200,
          body: savedPage({
            saved: savedHome,
            scope,
            cards,
            waitsFor,
          }),
        })
      }

      if (url.pathname.startsWith('/api/')) {
        return reply({
          res,
          status: 503,
          body: {
            error: 'Othrys is starting',
            code: 'STARTING',
          },
        })
      }

      const home = `/titan/${titanId}/`

      if (url.pathname === '/') {
        res.writeHead(
          302,
          { location: home },
        ).end()

        return
      }

      const [
        , id,
        rest,
      ] = TITAN_PATH.exec(url.pathname) ?? []

      if (id && TITAN_ID.test(id)) {
        if (rest === undefined) {
          res.writeHead(
            308,
            { location: `/titan/${id}/` },
          ).end()

          return
        }

        const path = rest === '/' || pageRoute({ path: rest }) ? '/' : rest

        if (path === '/') {
          res.once(
            'finish',
            () => {
              if (res.statusCode === 200) {
                pageServed()
              }
            },
          )
        }

        return serveStatic({
          req,
          res,
          path,
          home,
          page: {
            token: localToken(),
            identity: titanIdentity({ titanId: id }),
            base: `/titan/${id}/`,
          },
        })
      }

      if (SETTINGS_ROUTE.test(url.pathname)) {
        return serveStatic({
          req,
          res,
          path: '/',
          home,
          page: {
            token: localToken(),
            identity: titanIdentity({ titanId }),
            base: home,
          },
        })
      }

      serveStatic({
        req,
        res,
        path: url.pathname,
        home,
      })
    } catch (error) {
      log({
        level: 'error',
        operation: 'startup.request',
        error,
      })

      if (!res.headersSent && !res.destroyed) {
        reply({
          res,
          status: 500,
          body: {
            error: 'Saved startup data is unavailable',
            code: 'STARTING',
          },
        })
      } else {
        res.destroy()
      }
    }
  }

  const http = createServer(request)
  http.on(
    'upgrade',
    (
      _req,
      socket,
    ) => {
      if (starting) {
        socket.on(
          'error',
          () => socket.destroy(),
        )
        socket.end(
          'HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n',
          () => socket.destroy(),
        )
      }
    },
  )
  await new Promise<void>((
    resolve,
    reject,
  ) => {
    http.once(
      'error',
      reject,
    )

    const listening = () => {
      const bound = socket ? port : (http.address() as { port: number }).port

      for (const host of [
        `127.0.0.1:${bound}`,
        `localhost:${bound}`,
      ]) {
        hosts.add(host)
        origins.add(`http://${host}`)
      }

      http.removeListener(
        'error',
        reject,
      )
      resolve()
    }

    if (socket) {
      http.listen(
        localSocket({ path: socket }),
        listening,
      )
    } else {
      http.listen(
        port,
        '127.0.0.1',
        listening,
      )
    }
  })

  return {
    http,
    waitsFor({ what }: { what: string }) {
      waitsFor = what
      log({
        operation: 'startup.waits',
        name: what,
      })
    },
    activate({ request: live }: { request: RequestListener }) {
      starting = false
      saved = undefined
      http.removeListener(
        'request',
        request,
      )
      http.on(
        'request',
        live,
      )
    },
    close: () => new Promise<void>((
      resolve,
      reject,
    ) => {
      // eslint-disable-next-line othrys/object-params -- Node owns the close callback signature.
      http.close(error => error ? reject(error) : resolve())
      http.closeAllConnections()
    }),
  }
}
