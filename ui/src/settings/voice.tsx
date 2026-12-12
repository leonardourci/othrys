import { useEffect, useState } from 'react'
import { VOICE_IDLE_OPTIONS, type VoiceIdle, type VoiceSettings, type VoiceStatus } from '#voice/model.ts'
import { downloadProgress, isUsable, type VoiceServer } from '#web-voice/voice-api.ts'
import { Button, Select } from '#web-shared/ui/controls.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { SettingRow, SettingStack } from '#web-shared/ui/setting-row.tsx'
import type { Save } from './titan-settings.tsx'

const STATUS_POLL_MS = 1000
const IDLE_POLL_MS = 10_000
const REQUEST_TIMEOUT_MS = 30_000
const IDLE_LABELS: Record<VoiceIdle, string> = {
  never: 'Never',
  immediately: 'Immediately',
  sec15: '15 seconds',
  min2: '2 minutes',
  min5: '5 minutes',
  min10: '10 minutes',
  min15: '15 minutes',
  hour1: '1 hour',
}
const LANGUAGES = [
  {
    value: 'auto',
    label: 'Detect automatically',
  },
  {
    value: 'en',
    label: 'English',
  },
  {
    value: 'pt',
    label: 'Portuguese',
  },
  {
    value: 'ar',
    label: 'Arabic',
  },
  {
    value: 'zh',
    label: 'Chinese',
  },
  {
    value: 'nl',
    label: 'Dutch',
  },
  {
    value: 'fr',
    label: 'French',
  },
  {
    value: 'de',
    label: 'German',
  },
  {
    value: 'el',
    label: 'Greek',
  },
  {
    value: 'it',
    label: 'Italian',
  },
  {
    value: 'ja',
    label: 'Japanese',
  },
  {
    value: 'ko',
    label: 'Korean',
  },
  {
    value: 'pl',
    label: 'Polish',
  },
  {
    value: 'es',
    label: 'Spanish',
  },
  {
    value: 'vi',
    label: 'Vietnamese',
  },
]

async function request({
  action,
  method = 'GET',
  signal,
}: {
  action: string
  method?: string
  signal?: AbortSignal
}) {
  const token = document.querySelector<HTMLMetaElement>('meta[name=othrys-token]')?.content ?? ''
  const response = await fetch(
    `/api/voice/${action}`,
    {
      method,
      headers: { authorization: `Bearer ${token}` },
      signal: signal ? AbortSignal.any([
        signal,
        AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      ]) : AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    },
  )
  const body = await response.json() as VoiceStatus & { error?: string }

  if (!response.ok) {
    throw new Error(body.error ?? 'The voice server is unavailable.')
  }

  return body
}

function installedModelLabel({ status }: { status?: VoiceStatus }) {
  if (!status) {
    return 'Checking the installed voice model…'
  }

  const model = status.model.name

  return status.model.installed ? `${model} installed` : `${model} is not downloaded`
}

function programStatus({ server }: { server?: VoiceServer }) {
  if (server?.error) {
    return server.error
  }

  if (server?.installed) {
    return ''
  }

  if (server?.phase === 'downloading') {
    return 'Installing the voice server…'
  }

  if (server?.phase === 'verifying') {
    return 'Verifying the voice server…'
  }

  return ''
}

export function VoiceSettingsEditor({
  value,
  save,
}: {
  value: VoiceSettings
  save: Save
}) {
  const [
    status,
    setStatus,
  ] = useState<VoiceStatus>()
  const [
    error,
    setError,
  ] = useState('')
  const [
    pending,
    setPending,
  ] = useState(false)
  const [
    confirmDelete,
    setConfirmDelete,
  ] = useState(false)
  const [
    refresh,
    setRefresh,
  ] = useState(0)
  const programPhase = status?.server?.phase
  const programBusy = programPhase === 'downloading' || programPhase === 'verifying'
  const modelBusy = status ? [
    'downloading',
    'verifying',
    'loading',
  ].includes(status.phase) : false
  const busy = programBusy || modelBusy
  const available = status?.server?.available !== false
  const canDownload = available && status?.capabilities?.download !== false
  const canDelete = status?.capabilities?.delete !== false
  const progress = status ? downloadProgress({
    status,
    withProgram: true,
  }) : undefined
  const percentage = progress?.total ? Math.floor(progress.downloaded / progress.total * 100) : 0
  const downloading = programBusy || status?.phase === 'downloading'
  const phase = downloading ? `Downloading ${percentage}%` : status?.phase
  const installed = status ? isUsable({ status }) : false
  const programMessage = programStatus({ server: status?.server })
  const statusError = status?.server?.error ? '' : status?.error
  const modelSize = status ? `${(status.model.bytes / 1_000_000_000).toFixed(2)} GB` : ''
  const modelLicense = status?.model.license ?? 'License not reported'
  const installedLabel = installedModelLabel({ status })
  const change = ({ patch }: { patch: Partial<VoiceSettings> }) => save({
    patch: {
      voice: {
        ...value,
        ...patch,
      },
    },
  })

  useEffect(
    () => {
      const controller = new AbortController()
      let timer: ReturnType<typeof setTimeout>

      const poll = async () => {
        try {
          const next = await request({
            action: 'status',
            signal: controller.signal,
          })

          if (controller.signal.aborted) {
            return
          }

          setStatus(next)
          setError('')
          const active = next.server?.phase === 'downloading' || next.server?.phase === 'verifying' || next.phase === 'downloading' || next.phase === 'verifying' || next.phase === 'loading'
          timer = setTimeout(
            poll,
            active ? STATUS_POLL_MS : IDLE_POLL_MS,
          )
        } catch (failure) {
          if (!controller.signal.aborted) {
            setError(failure instanceof Error ? failure.message : 'The voice server is unavailable.')
          }
        }
      }

      timer = setTimeout(
        poll,
        0,
      )

      return () => {
        controller.abort()
        clearTimeout(timer)
      }
    },
    [
      value.serverUrl,
      refresh,
    ],
  )

  const act = async ({
    action,
    method,
  }: {
    action: string
    method: string
  }) => {
    setPending(true)
    setError('')

    try {
      setStatus(await request({
        action,
        method,
      }))
      setRefresh(current => current + 1)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The voice request failed.')
    } finally {
      setPending(false)
      setConfirmDelete(false)
    }
  }

  return (
    <SettingStack className="voice-settings w-full [&>.setting-row]:self-stretch">
      <div className="flex w-full items-center justify-between gap-3 px-5 pt-4">
        <h3 className="m-0 text-ui font-semibold">Voice input</h3>
        <IconButton
          icon="reset"
          label="Refresh status"
          title="Refresh status"
          disabled={pending}
          onClick={() => setRefresh(current => current + 1)}
        />
      </div>
      <ul aria-label="Voice models" className="m-0 w-full list-none px-5 py-0">
        <li aria-label={installedLabel} className="flex items-center justify-between gap-3 py-2">
          <div className="min-w-0">
            <p className="m-0 text-ui font-medium">{status?.model.name ?? 'Cohere Transcribe 2 (Q8)'}</p>
            <p role="status" className="m-0 text-meta text-muted">{status ? `${modelSize} · ${modelLicense}` : 'Checking…'}</p>
            {programMessage && <p role={status?.server?.error ? 'alert' : 'status'} className="m-0 text-meta text-muted">{programMessage}</p>}
          </div>
          {status && canDownload && !installed && (
            <Button
              aria-label="Download model"
              variant="surface"
              disabled={pending || busy}
              onClick={() => act({
                action: 'download',
                method: 'POST',
              })}
            >
              <span role={busy ? 'status' : undefined}>{busy ? phase : 'Download'}</span>
            </Button>
          )}
          {canDelete && installed && (
            <IconButton
              icon="trash"
              label="Delete model"
              title="Delete model"
              disabled={pending || busy}
              onClick={() => setConfirmDelete(true)}
            />
          )}
        </li>
      </ul>
      {statusError && <p role="alert" className="px-5 text-meta text-red">{statusError}</p>}
      {error && <p role="alert" className="px-5 text-meta text-red">{error}</p>}
      <SettingRow icon="world" label="Spoken language" description="">
        <Select
          label="Spoken language"
          value={value.language}
          options={LANGUAGES}
          onChange={({ value: language }) => change({ patch: { language } })}
        />
      </SettingRow>
      <SettingRow icon="waiting" label="Unload model after" description="">
        <Select
          label="Unload idle voice model after"
          value={value.idleUnload}
          options={VOICE_IDLE_OPTIONS.map(value => ({
            value,
            label: IDLE_LABELS[value],
          }))}
          onChange={({ value: idleUnload }) => change({
            patch: { idleUnload: idleUnload as VoiceIdle },
          })}
        />
      </SettingRow>
      {confirmDelete && (
        <Dialog title="Delete voice model?" close={() => setConfirmDelete(false)}>
          <p>
            This removes {status?.model.name} from the server’s cache.
            {!value.serverUrl && 'Other apps, including Handy, will need to download it again.'}
          </p>
          <Button
            variant="primary"
            disabled={pending}
            onClick={() => act({
              action: 'model',
              method: 'DELETE',
            })}
          >Delete model
          </Button>
          <Button disabled={pending} onClick={() => setConfirmDelete(false)}>Cancel</Button>
        </Dialog>
      )}
    </SettingStack>
  )
}
