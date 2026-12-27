import { COMMON, guard, parse } from '#cli/cli-support.ts'
import { TitanError } from '#store/errors.ts'
import { readSettings } from '#settings/store.ts'
import { isVoiceStatus, type VoiceStatus } from './model.ts'
import type { VoiceService } from './service.ts'

const REQUEST_TIMEOUT_MS = 30_000

export const runningVoice = { service: undefined as VoiceService | undefined }

const unavailable = () => new TitanError({
  message: 'the voice server did not answer',
  code: 'VOICE_UNAVAILABLE',
  help: ['Run `othrys voice status` again; Settings > Voice shows the same state'],
})

const shown = ({ status }: { status: VoiceStatus }) => {
  const shownStatus: Record<string, unknown> = {
    phase: status.phase,
    model: {
      name: status.model.name,
      installed: status.model.installed,
      bytes: status.model.bytes,
      downloadedBytes: status.downloadedBytes,
    },
  }

  if (status.error) {
    shownStatus.error = status.error
  }

  return shownStatus
}

function nextStep({ status }: { status: VoiceStatus }): string {
  if (status.model.installed) {
    return 'Voice input is installed; press the microphone in Othrys to dictate'
  }

  if (status.capabilities?.download === false) {
    return 'Upgrade to a build from GitHub, or build the voice server with `pnpm voice:build` and `pnpm run build`'
  }

  const busy = status.phase === 'downloading' || status.phase === 'verifying'

  return busy ? 'Run `othrys voice status` to follow the download' : 'Run `othrys voice install` to download the speech model'
}

export const voice = guard({
  handler: async ({ args }) => {
    const { positionals } = parse({
      args,
      options: COMMON,
      positionals: 1,
    })
    const action = positionals[0] ?? 'status'

    if (action !== 'install' && action !== 'status') {
      throw new TitanError({
        message: `unknown voice action: ${action}`,
        code: 'VALIDATION_ERROR',
        help: ['Use `othrys voice install` or `othrys voice status`'],
      })
    }

    const { service } = runningVoice

    if (!service) {
      throw unavailable()
    }

    const { serverUrl } = readSettings().settings.voice

    if (serverUrl && action === 'install') {
      throw new TitanError({
        message: `voice.serverUrl in settings.json uses the voice server at ${serverUrl}, which Othrys does not install`,
        code: 'VALIDATION_ERROR',
        help: ['Clear voice.serverUrl to use the voice server Othrys installs'],
      })
    }

    const { body } = await service.request({
      serverUrl,
      path: action === 'install' ? '/voice/download' : '/voice/status',
      method: action === 'install' ? 'POST' : 'GET',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }).catch(() => {
      throw unavailable()
    })

    if (!isVoiceStatus({ value: body })) {
      throw unavailable()
    }

    const status = body as VoiceStatus

    return {
      voice: shown({ status }),
      help: [nextStep({ status })],
    }
  },
})
