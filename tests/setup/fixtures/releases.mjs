import { existsSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'

const RELEASES = 'https://github.com/leonardourci/othrys/releases'
const originalFetch = globalThis.fetch

// eslint-disable-next-line othrys/object-params -- fetch owns this callback signature.
globalThis.fetch = async (
  input,
  init,
) => {
  const url = String(input)

  if (!url.startsWith(`${RELEASES}/`)) {
    return originalFetch(
      input,
      init,
    )
  }

  if (url.startsWith(`${RELEASES}/tag/`)) {
    return new Response(null)
  }

  const file = join(
    process.env.OTHRYS_FAKE_RELEASES,
    basename(url),
  )

  return existsSync(file) ? new Response(readFileSync(file)) : new Response(
    null,
    { status: 404 },
  )
}
