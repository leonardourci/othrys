import { useEffect, useState } from 'react'
import { VOICE_IDLE_OPTIONS, type VoiceIdle, type VoiceSettings, type VoiceStatus } from '#voice/model.ts'
import { downloadProgress, isUsable, type VoiceServer } from '#web-voice/voice-api.ts'
import { Button, NumberField } from '#web-shared/ui/controls.tsx'
import { ProgressRing } from '#web-shared/ui/progress-ring.tsx'
import { RefreshButton } from '#web-shared/ui/refresh-button.tsx'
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
  if (!status || status.server?.updating) {
    return 'Checking the installed voice model…'
  }

  const model = status.model.name

  return status.model.installed ? `${model} installed` : `${model} is not downloaded`
}

function programStatus({ server }: { server?: VoiceServer }) {
  if (server?.error) {
    return server.error
  }

  if (server?.updating) {
    return 'Updating the voice server…'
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
  const updating = status?.server?.updating === true
  const programBusy = updating || programPhase === 'downloading' || programPhase === 'verifying'
  const modelBusy = status ? [
    'downloading',
    'verifying',
    'loading',
  ].includes(status.phase) : false
  const busy = programBusy || modelBusy
  const available = status?.server?.available !== false
  const canDownload = available && status?.capabilities?.download !== false
  const canDelete = status?.capabilities?.delete !== false
  const [
    includeProgram,
    setIncludeProgram,
  ] = useState(false)
  const progress = status ? downloadProgress({
    status,
    withProgram: includeProgram || status.server?.installed === false,
  }) : undefined
  const percentage = progress?.total ? progress.downloaded / progress.total * 100 : 0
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

          if (next.server?.installed === false) {
            setIncludeProgram(true)
          }

          setError('')
          const active = next.server?.updating || next.server?.phase === 'downloading' || next.server?.phase === 'verifying' || next.phase === 'downloading' || next.phase === 'verifying' || next.phase === 'loading'
          timer = setTimeout(
            poll,
            active ? STATUS_POLL_MS : IDLE_POLL_MS,
          )
        } catch (failure) {
          if (!controller.signal.aborted) {
            setError(failure instanceof Error ? failure.message : 'The voice server is unavailable.')
            timer = setTimeout(
              poll,
              IDLE_POLL_MS,
            )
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
      value.idleUnload,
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
    if (action === 'download') {
      setIncludeProgram(status?.server?.installed === false)
    }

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
        <h3 className="text-ui">Voice input</h3>
        <RefreshButton
          label="Refresh status"
          title="Refresh status"
          disabled={pending}
          refresh={() => act({
            action: 'status',
            method: 'GET',
          })}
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
            <ProgressRing value={busy ? percentage : undefined} label={updating ? 'Updating the voice server' : 'Downloading voice model'}>
              <IconButton
                icon="download"
                label="Download model"
                title="Download model"
                disabled={pending || busy}
                onClick={() => act({
                  action: 'download',
                  method: 'POST',
                })}
              />
            </ProgressRing>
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
      <SettingRow icon="waiting" label="Unload model after" description="Frees memory when you haven't dictated for a while; the next recording loads it again.">
        <NumberField
          label="Unload model after"
          value={VOICE_IDLE_OPTIONS.indexOf(value.idleUnload)}
          min={0}
          max={VOICE_IDLE_OPTIONS.length - 1}
          step={1}
          slider={{
            max: VOICE_IDLE_OPTIONS.length - 1,
            initial: VOICE_IDLE_OPTIONS.indexOf('min5'),
            format: ({ value: index }) => IDLE_LABELS[VOICE_IDLE_OPTIONS[index]],
          }}
          onChange={({ value: index }) => change({
            patch: { idleUnload: VOICE_IDLE_OPTIONS[index] },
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
