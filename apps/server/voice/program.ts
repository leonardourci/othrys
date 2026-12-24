import { existsSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { RELEASE_TAG, runningVersion, type OthrysVersion } from '#cli/version.ts'
import { isCanary } from '#cli/version-name.ts'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { OTHRYS_ROOT } from '#store/installation.ts'
import { log } from '#core/diagnostics.ts'
import { voiceAssetCache } from './asset-cache.ts'
import { readVoiceAsset, VoiceAssetUnavailable, type VoiceAsset } from './asset-source.ts'
import type { VoiceServerStatus } from './model.ts'

const METADATA_RECHECK_MS = 5 * 60_000
const UPDATE_RETRY_MS = 5 * 60_000
const UPDATE_WAIT_MS = 20_000

type Ready = ({
  path,
  signal,
}: {
  path: string
  signal: AbortSignal
}) => Promise<void>

export interface VoiceProgramOptions {
  manifestUrl?: string
  version?: OthrysVersion
  programPaths?: string[]
  platform?: string
  architecture?: string
}

function programPaths() {
  const name = process.platform === 'win32' ? 'othrys-voice-server.exe' : 'othrys-voice-server'

  return [
    fileURLToPath(new URL(
      `../voice-server/${name}`,
      import.meta.url,
    )),
    join(
      OTHRYS_ROOT,
      'voice-server/target/release',
      name,
    ),
  ]
}

export function voiceProgram({ ...options }: VoiceProgramOptions = {}) {
  const version = options.version ?? runningVersion
  const canary = !options.manifestUrl && isCanary({ label: version.label })
  const stable = !options.manifestUrl && RELEASE_TAG.test(version.label)
  const stableVersion = stable ? version.label.slice(1) : undefined
  const cache = voiceAssetCache({
    ...options,
    fingerprint: canary ? version.voiceProgram ?? '' : undefined,
    version: stableVersion,
  })
  const abort = new AbortController()
  let asset: VoiceAsset | undefined
  let metadata: Promise<void> | undefined
  let checkedAt = 0
  let installation: Promise<void> | undefined
  let updateTriedAt = 0
  let earlierFailedAt = 0
  let unanswered = false
  let state: VoiceServerStatus = {
    installed: false,
    available: true,
    phase: 'missing',
    bytes: 0,
    downloadedBytes: 0,
    license: 'Apache-2.0',
  }

  const local = () => {
    if (process.env.OTHRYS_VOICE_SERVER) {
      return process.env.OTHRYS_VOICE_SERVER
    }

    return (options.programPaths ?? programPaths()).find(path => existsSync(path))
  }

  const fail = ({ error }: { error: unknown }) => {
    state = {
      ...state,
      phase: 'error',
      error: unanswered
        ? 'The updated voice server did not start. The next dictation tries again.'
        : 'The voice server could not be downloaded or verified. Try again.',
    }
    log({
      operation: 'voice.program.error',
      level: 'error',
      code: 'VOICE_UNAVAILABLE',
      action: state.updating ? 'update' : 'install',
      error,
    })
  }

  const inspect = async () => {
    const path = local()

    if (path) {
      state = {
        ...state,
        installed: true,
        available: true,
        phase: 'ready',
      }

      return path
    }

    const installed = await cache.installed()

    if (installed) {
      state = {
        ...state,
        installed: true,
        available: true,
        phase: 'ready',
        bytes: installed.asset.bytes,
        downloadedBytes: installed.asset.bytes,
        version: installed.asset.version,
      }

      return installed.path
    }

    if (state.installed) {
      state = {
        ...state,
        installed: false,
        phase: 'missing',
        downloadedBytes: 0,
        error: undefined,
      }
    }

    return undefined
  }

  const discover = async () => {
    if (!metadata || Date.now() - checkedAt > METADATA_RECHECK_MS) {
      checkedAt = Date.now()
      metadata = readVoiceAsset({
        ...options,
        signal: abort.signal,
      }).then(found => {
        asset = found
        state = {
          ...state,
          available: !!found,
          bytes: found?.bytes ?? 0,
          version: found?.version,
          error: found ? undefined : 'A voice server is not available for this platform.',
        }
      })
        .catch(error => {
          asset = undefined
          checkedAt = 0
          state = {
            ...state,
            available: false,
            error: error instanceof VoiceAssetUnavailable ? error.message : 'Voice server build information is unavailable. Try refreshing its status.',
          }
        })
    }

    await metadata
  }

  const install = async ({ ready }: { ready: Ready }) => {
    const since = performance.now()
    let path = await inspect()

    if (!path) {
      await discover()

      if (!asset) {
        throw new VoiceAssetUnavailable(state.error ?? 'The voice server is unavailable.')
      }

      state = {
        ...state,
        phase: 'downloading',
        error: undefined,
      }
      path = await cache.download({
        asset,
        signal: abort.signal,
        progress: ({
          bytes,
          verifying,
        }) => {
          state = {
            ...state,
            phase: verifying ? 'verifying' : 'downloading',
            downloadedBytes: bytes,
          }
        },
      })
      state = {
        ...state,
        installed: true,
        phase: 'ready',
      }
      log({
        operation: 'voice.program.download',
        action: state.updating ? 'update' : 'install',
        name: asset.version,
        bytes: asset.bytes,
        ms: performance.now() - since,
      })
    }

    if (state.updating) {
      unanswered = true
    }

    await ready({
      path,
      signal: abort.signal,
    })
    unanswered = false
    state = {
      ...state,
      error: undefined,
    }
  }

  const begin = ({ ready }: { ready: Ready }) => {
    installation = install({ ready }).catch(error => {
      if (error instanceof VoiceAssetUnavailable) {
        state = {
          ...state,
          available: false,
          phase: 'error',
          error: error.message,
        }
        log({
          operation: 'voice.program.unavailable',
          level: 'warn',
          code: 'VOICE_UNAVAILABLE',
          error,
        })
      } else {
        fail({ error })
      }
    })
      .finally(() => {
        state = {
          ...state,
          updating: undefined,
        }
        installation = undefined
      })
  }

  const earlier = async () => {
    const failed = Date.now() - earlierFailedAt < UPDATE_RETRY_MS

    return failed || local() ? undefined : (await cache.earlier())?.path
  }

  return {
    path: async () => await inspect() ?? await earlier(),
    earlier,
    earlierFailed({ error }: { error: unknown }) {
      earlierFailedAt = Date.now()
      log({
        operation: 'voice.program.earlier',
        level: 'warn',
        code: 'VOICE_UNAVAILABLE',
        error,
      })
    },
    updating: () => state.updating === true,
    async status({ earlierServes }: { earlierServes: boolean }) {
      try {
        if (!await inspect() && !installation && !earlierServes) {
          await discover()
        }
      } catch (error) {
        fail({ error })
      }

      const updatePhase = state.phase === 'ready' ? 'verifying' : state.phase

      if (earlierServes) {
        return {
          ...state,
          installed: true,
          available: true,
          phase: state.updating ? updatePhase : 'ready',
          error: undefined,
        }
      }

      if (state.updating) {
        return {
          ...state,
          installed: false,
          phase: updatePhase,
        }
      }

      if (unanswered) {
        return {
          ...state,
          installed: false,
          available: false,
          phase: 'error',
        }
      }

      return { ...state }
    },
    download({ ready }: { ready: Ready }) {
      if (!installation) {
        begin({ ready })
      }
    },
    async update({ ready }: { ready: Ready }) {
      if (installation || local()) {
        return
      }

      let outdated: boolean

      try {
        outdated = await cache.outdated()
      } catch (error) {
        fail({ error })

        return
      }

      const downloadDue = outdated && Date.now() - updateTriedAt >= UPDATE_RETRY_MS
      const free = !installation && !abort.signal.aborted

      if ((downloadDue || unanswered) && free) {
        updateTriedAt = Date.now()
        state = {
          ...state,
          updating: true,
        }
        begin({ ready })
      }
    },
    async updated() {
      if (state.updating) {
        await Promise.race([
          installation,
          delay(
            UPDATE_WAIT_MS,
            undefined,
            { ref: false },
          ),
        ])
      }
    },
    async removeOlder() {
      try {
        await cache.removeOlder()
      } catch (error) {
        log({
          operation: 'voice.program.cleanup',
          level: 'warn',
          error,
        })
      }
    },
    async close() {
      abort.abort()
      await installation
    },
  }
}
