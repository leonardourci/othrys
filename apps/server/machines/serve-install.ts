import type { IncomingMessage, ServerResponse } from 'node:http'
import { TitanError } from '#store/errors.ts'
import { pastedScript, readProgram } from './install-script.ts'

const PATH = '/vitals'

export const isInstallPath = ({ path }: { path: string }) => path === PATH || path.startsWith(`${PATH}/`)

function scriptFor({ req }: { req: IncomingMessage }): Promise<string> {
  const scheme = req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'

  return pastedScript({
    from: `${scheme}://${req.headers.host}`,
    windows: /PowerShell/.test(req.headers['user-agent'] ?? ''),
  })
}

export async function serveInstall({
  path,
  req,
  res,
}: {
  path: string
  req: IncomingMessage
  res: ServerResponse
}): Promise<void> {
  const platform = path.slice(PATH.length + 1)

  try {
    const body = platform ? await readProgram({ platform }) : await scriptFor({ req })
    res.writeHead(
      200,
      {
        'content-type': platform ? 'application/octet-stream' : 'text/plain; charset=utf-8',
        'cache-control': 'no-store',
      },
    ).end(body)
  } catch (error) {
    if (!(error instanceof TitanError)) {
      throw error
    }

    res.writeHead(404).end(`${error.message}\n`)
  }
}
