import { randomUUID, timingSafeEqual } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { titanImageFile } from '#chat/image-files.ts'
import { IMAGE_TYPES, MAX_IMAGE_BYTES, imageExtension, imageLine } from '#chat/images.ts'
import { isComputerPicture, isOwnerInput, serveComputerPicture, takeOwnerInput } from '#computer/pictures.ts'
import { listFolders } from '#projects/folders.ts'
import { othrysHome, privateDir } from '#store/storage.ts'
import { indexedTaskFolder, indexedTaskOwner } from '#store/task-index.ts'
import { DOCUMENT_PAGE, serveDocumentPage } from '#documents/page.ts'
import { drawingPlace } from '#drawings/files.ts'
import { serveDrawing } from '#drawings/serve.ts'
import { buildId, readBytes, reply, serveStatic } from './server-http.ts'
import { pageRoute, type TitanRequest } from './server-transport.ts'

export function createServerRoutes({
  titanId,
  dir,
  url,
  token,
  identity,
}: {
  titanId: string
  dir: string
  url: string
  token: Buffer
  identity: string
}) {
  const authorized = ({ given }: { given: string | null }) => {
    const bytes = Buffer.from(given ?? '')

    return token.length > 0 && bytes.length === token.length && timingSafeEqual(
      bytes,
      token,
    )
  }

  const ownTaskFolder = ({ task }: { task: string }) => {
    const placed = {
      home: othrysHome(),
      task,
    }

    return indexedTaskOwner(placed) === titanId ? indexedTaskFolder(placed) : undefined
  }

  // The server has already checked Host and Origin.
  const request = ({
    req,
    res,
    path,
    search,
  }: TitanRequest) => {
    // An image dropped or pasted into a composer; the message then carries its path.
    if (req.method === 'POST' && path === '/attachments') {
      if (!authorized({
        given: req.headers.authorization?.replace(
          /^Bearer /,
          '',
        ) ?? null,
      })) {
        return reply({
          res,
          status: 401,
          body: {
            error: 'missing or wrong token',
            code: 'UNAUTHORIZED',
          },
        })
      }

      const extension = imageExtension({ type: req.headers['content-type'] ?? '' })

      if (!extension) {
        return reply({
          res,
          status: 415,
          body: {
            error: `images only: ${Object.values(IMAGE_TYPES).join(', ')}`,
            code: 'VALIDATION_ERROR',
          },
        })
      }

      return readBytes({
        req,
        limit: MAX_IMAGE_BYTES,
      }).then(
        bytes => {
          const folder = join(
              dir,
              'attachments',
            ), file = join(
              folder,
              `${randomUUID()}${extension}`,
            )

          try {
            privateDir({ dir: folder })
            writeFileSync(
              file,
              bytes,
              { mode: 0o600 },
            )
          } catch (error) {
            return reply({
              res,
              status: 500,
              body: {
                error: `could not store the image: ${(error as Error).message}`,
                code: 'UNKNOWN',
              },
            })
          }

          reply({
            res,
            status: 200,
            body: {
              path: file,
              line: imageLine({ path: file }),
            },
          })
        },
        (error: Error) => reply({
          res,
          status: 413,
          body: {
            error: error.message,
            code: 'VALIDATION_ERROR',
          },
        }),
      )
    }

    if (req.method === 'POST' && isOwnerInput({ path })) {
      if (!authorized({
        given: req.headers.authorization?.replace(
          /^Bearer /,
          '',
        ) ?? null,
      })) {
        return reply({
          res,
          status: 401,
          body: {
            error: 'missing or wrong token',
            code: 'UNAUTHORIZED',
          },
        })
      }

      return takeOwnerInput({
        req,
        res,
        titanId,
        path,
      })
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return reply({
        res,
        status: 405,
        body: {
          error: 'method not allowed',
          code: 'METHOD_NOT_ALLOWED',
        },
      })
    }

    const taskPicture = /^\/tasks\/([^/]+)\/((?:documents|pictures)\/.+)$/.exec(path)
    const image = /^\/((?:attachments|copies|documents)\/.+)$/.exec(path)?.[1]
      ?? taskPicture?.[2]

    // An <img> cannot send a header, so the page passes its token in the query, as for the WebSocket.
    if (image !== undefined) {
      if (!authorized({
        given: new URL(
          req.url ?? '/',
          'http://localhost',
        ).searchParams.get('token'),
      })) {
        return reply({
          res,
          status: 401,
          body: {
            error: 'missing or wrong token',
            code: 'UNAUTHORIZED',
          },
        })
      }

      const sharedFolder = image.startsWith('documents/') ? othrysHome() : dir
      const folder = taskPicture ? ownTaskFolder({ task: taskPicture[1]! }) : sharedFolder
      const served = folder === undefined ? undefined : titanImageFile({
        dir: folder,
        route: image,
      })

      if (!served) {
        return reply({
          res,
          status: 404,
          body: {
            error: 'image not found',
            code: 'NOT_FOUND',
          },
        })
      }

      if (req.headers['if-none-match'] === served.version) {
        return void res.writeHead(304).end()
      }

      return void res.writeHead(
        200,
        {
          'content-type': served.type,
          etag: served.version,
          'x-content-type-options': 'nosniff',
          // A task copy's bytes come from its repository, so they never run as a page.
          'content-security-policy': "default-src 'none'; sandbox",
          // A stored attachment never changes; an image in a task copy can.
          'cache-control': served.stored ? 'private, max-age=31536000, immutable' : 'private, no-cache',
        },
      )
        .end(served.body)
    }

    if (isComputerPicture({ path })) {
      if (!authorized({ given: new URLSearchParams(search).get('token') })) {
        return reply({
          res,
          status: 401,
          body: {
            error: 'missing or wrong token',
            code: 'UNAUTHORIZED',
          },
        })
      }

      return serveComputerPicture({
        res,
        titanId,
        path,
      })
    }

    const drawing = drawingPlace({
      titan: titanId,
      path,
    })

    if (drawing) {
      return serveDrawing({
        res,
        place: drawing,
        token: token.toString(),
        search,
      })
    }

    if (path === DOCUMENT_PAGE) {
      return serveDocumentPage({
        res,
        titanId,
        token: token.toString(),
        search,
      })
    }

    if (path === '/folders') {
      const query = new URL(
        req.url ?? '/',
        'http://localhost',
      ).searchParams

      return listFolders({
        path: query.get('path') ?? '',
        repository: query.get('repository') ?? '',
        withFiles: query.get('files') === '1',
      }).then(
        body => reply({
          res,
          status: 200,
          body,
        }),
        (error: Error) => reply({
          res,
          status: 400,
          body: {
            error: error.message,
            code: 'FOLDER_UNAVAILABLE',
          },
        }),
      )
    }

    if (path === '/health') {
      return reply({
        res,
        status: 200,
        body: {
          titanId,
          pid: process.pid,
          build: buildId(),
        },
      })
    }

    const mounted = new URL(url)
    const page = {
      token: token.toString(),
      identity,
      base: mounted.pathname,
    }
    serveStatic({
      req,
      res,
      path: pageRoute({ path }) ? '/' : path,
      home: `${page.base}${search}`,
      page,
    })
  }

  return request
}
