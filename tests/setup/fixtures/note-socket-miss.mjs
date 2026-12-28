import http from 'node:http'
import { writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'

const request = http.request

// eslint-disable-next-line othrys/object-params -- Node owns the overloaded request signature.
http.request = (...args) => {
  const call = Reflect.apply(
    request,
    http,
    args,
  )
  call.once(
    'error',
    error => {
      if (error.code === 'ENOENT') {
        writeFileSync(
          process.env.OTHRYS_SOCKET_MISS_FILE,
          '',
        )
      }
    },
  )

  return call
}

syncBuiltinESMExports()
