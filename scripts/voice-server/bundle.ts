import { chmodSync, copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

export function bundleVoice({
  root,
  out,
}: {
  root: string
  out: string
}): boolean {
  const target = resolve(
    root,
    process.env.CARGO_TARGET_DIR ?? 'apps/voice-server/target',
  )
  const triple = process.env.CARGO_BUILD_TARGET
  const release = triple ? join(
    target,
    triple,
    'release',
  ) : join(
    target,
    'release',
  )
  const name = process.platform === 'win32' ? 'othrys-voice-server.exe' : 'othrys-voice-server'
  const source = join(
    release,
    name,
  )

  if (!existsSync(source)) {
    return false
  }

  const folder = join(
    out,
    'voice-server',
  )
  mkdirSync(
    folder,
    { recursive: true },
  )
  const destination = join(
    folder,
    name,
  )
  copyFileSync(
    source,
    destination,
  )
  chmodSync(
    destination,
    0o755,
  )

  return true
}
