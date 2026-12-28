import { request, type OutgoingHttpHeaders } from 'node:http'
import { localSocket } from '#store/local-socket.ts'

const FIRST_SUCCESS_STATUS = 200
const LAST_SUCCESS_STATUS = 299

export async function localRequest({
  port,
  socket,
  path,
  method = 'GET',
  headers,
  body,
  timeoutMs,
}: {
  port: number
  socket?: string
  path: string
  method?: string
  headers?: OutgoingHttpHeaders
  body?: string
  timeoutMs?: number
}): Promise<{
  ok: boolean
  status: number | undefined
  text: string
}> {
  return await new Promise((
    resolve,
    reject,
  ) => {
    const call = request(
      {
        host: '127.0.0.1',
        port,
        socketPath: socket ? localSocket({ path: socket }) : undefined,
        path,
        method,
        // KEEP: A shared agent's idle timeout would cut commands that take longer than five seconds.
        agent: false,
        signal: timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs),
        headers: {
          host: `127.0.0.1:${port}`,
          ...headers,
        },
      },
      response => {
        let text = ''
        response.setEncoding('utf8')
        response.on(
          'data',
          (chunk: string) => text += chunk,
        )
        response.on(
          'error',
          reject,
        )
        response.on(
          'end',
          () => {
            const status = response.statusCode
            const ok = status !== undefined
              && status >= FIRST_SUCCESS_STATUS
              && status <= LAST_SUCCESS_STATUS
            resolve({
              ok,
              status,
              text,
            })
          },
        )
      },
    )
    call.on(
      'error',
      reject,
    )
    call.end(body)
  })
}
