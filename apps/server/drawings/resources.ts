import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, extname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { within } from '#store/paths.ts'

const ADDRESS_SCHEME = /^(?:[a-z][\w+.-]*:|\/\/|#)/i
const MEDIA_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.vtt': 'text/vtt',
}

const isPageAddress = ({ address }: { address: string }) => !ADDRESS_SCHEME.test(address)

export function pageResource({
  root,
  from,
  address,
}: {
  root: string
  from: string
  address: string
}): string | undefined {
  if (!address || !isPageAddress({ address })) {
    return
  }

  try {
    const pathname = decodeURIComponent(address.split(/[?#]/)[0]!)
    const path = resolve(
      dirname(from),
      pathname,
    )

    if (!within({
      root,
      path,
    })) {
      return
    }

    const actual = realpathSync(path)

    if (!within({
      root,
      path: actual,
    }) || !statSync(actual).isFile()) {
      return
    }

    return actual
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code

    if (error instanceof URIError || [
      'ENOENT',
      'ENOTDIR',
      'EACCES',
      'ELOOP',
      'ENAMETOOLONG',
      'ERR_INVALID_ARG_VALUE',
    ].includes(code ?? '')) {
      return
    }

    throw error
  }
}

export function embeddedResource({
  root,
  from,
  address,
}: {
  root: string
  from: string
  address: string
}): string {
  const path = pageResource({
    root,
    from,
    address,
  })

  if (!path) {
    return address
  }

  const mediaType = MEDIA_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream'
  const fragment = address.includes('#') ? `#${address.split('#').slice(1)
    .join('#')}` : ''

  // Distinct source URLs must retain distinct srcset density candidates.
  const identity = createHash('sha256').update(new URL(
    address,
    pathToFileURL(from),
  ).href)
    .digest('hex')

  return `data:${mediaType};name=${identity};base64,${readFileSync(path).toString('base64')}${fragment}`
}
