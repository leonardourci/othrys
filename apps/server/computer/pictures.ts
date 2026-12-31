import type { IncomingMessage, ServerResponse } from 'node:http'
import { readBody, reply } from '#connection/server-http.ts'
import { TitanError } from '#store/errors.ts'
import { iconOf } from './icons.ts'
import { readOwnerInput } from './owner-input.ts'
import { runningComputer } from './running.ts'

const PICTURE = /^\/computer\/tasks\/([^/]+)\/picture$/
const INPUT = /^\/computer\/tasks\/([^/]+)\/input$/
const ICON = /^\/computer\/icons\/([a-f0-9]+)$/
const FOREVER = 'private, max-age=31536000, immutable'

export const isComputerPicture = ({ path }: { path: string }) =>
  PICTURE.test(path) || ICON.test(path)

const show = ({
  res,
  type,
  bytes,
  cache,
}: {
  res: ServerResponse
  type: string
  bytes: Buffer
  cache: string
}) => void res.writeHead(
  200,
  {
    'content-type': type,
    'cache-control': cache,
    'x-content-type-options': 'nosniff',
  },
).end(bytes)

const missing = ({
  res,
  reason,
}: {
  res: ServerResponse
  reason: string
}) => reply({
  res,
  status: 404,
  body: { missing: reason },
})

export const isOwnerInput = ({ path }: { path: string }) => INPUT.test(path)

// KEEP: A press or a text of the owner, while they have the window. It comes in the body, never in an address or a log.
export async function takeOwnerInput({
  req,
  res,
  titanId,
  path,
}: {
  req: IncomingMessage
  res: ServerResponse
  titanId: string
  path: string
}): Promise<void> {
  try {
    const done = await runningComputer.service?.ownerDoes({
      titanId,
      task: decodeURIComponent(INPUT.exec(path)![1]!),
      input: readOwnerInput({ value: await readBody({ req }) }),
    })

    return reply({
      res,
      status: done ? 200 : 409,
      body: done ?? { error: 'You do not have this window' },
    })
  } catch (error) {
    if (!(error instanceof TitanError)) {
      throw error
    }

    return reply({
      res,
      status: 400,
      body: {
        error: error.message,
        code: error.code,
      },
    })
  }
}

// KEEP: For the owner's page only, which asks with its token. Neither the server nor the browser keeps a window's picture.
export async function serveComputerPicture({
  res,
  titanId,
  path,
}: {
  res: ServerResponse
  titanId: string
  path: string
}): Promise<void> {
  const icon = ICON.exec(path)?.[1]

  if (icon) {
    const bytes = iconOf({ id: icon })

    return bytes ? show({
      res,
      type: 'image/png',
      bytes,
      cache: FOREVER,
    }) : missing({
      res,
      reason: 'none',
    })
  }

  const task = decodeURIComponent(PICTURE.exec(path)![1]!)
  const seen = await runningComputer.service?.picture({
    titanId,
    task,
  }) ?? { missing: 'none' }

  return 'picture' in seen ? show({
    res,
    type: 'image/jpeg',
    bytes: seen.picture,
    cache: 'no-store',
  }) : missing({
    res,
    reason: seen.missing,
  })
}
