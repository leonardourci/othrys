import { useDisclosure } from '#web-shared/ui/disclosure.ts'
import { useEffect, useState } from 'react'
import { VOICE_IDLE_OPTIONS, type VoiceIdle, type VoiceSettings, type VoiceStatus } from '#voice/model.ts'
import { deleteModel, readStatus, startDownload } from '#web-voice/voice-api.ts'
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

const message = ({ error }: { error: unknown }) => error instanceof Error ? error.message : 'The voice server is unavailable.'

function installedModelLabel({ status }: { status?: VoiceStatus }) {
  if (!status) {
    return 'Checking the installed voice model…'
  }

  const model = status.model.name

  return status.model.installed ? `${model} installed` : `${model} is not downloaded`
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
    toggleConfirmDelete,
    closeConfirmDelete,
  ] = useDisclosure({ initial: false })
  const [
    refresh,
    setRefresh,
  ] = useState(0)
  const busy = status ? [
    'downloading',
    'verifying',
    'loading',
  ].includes(status.phase) : false
  const canDownload = status?.capabilities?.download !== false
  const canDelete = status?.capabilities?.delete !== false
  const percentage = status?.totalBytes ? status.downloadedBytes / status.totalBytes * 100 : 0
  const installed = status?.model.installed ?? false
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
          const next = await readStatus({
            signal: AbortSignal.any([
              controller.signal,
              AbortSignal.timeout(REQUEST_TIMEOUT_MS),
            ]),
          })

          if (controller.signal.aborted) {
            return
          }

          setStatus(next)
          setError('')
          const active = next.phase === 'downloading' || next.phase === 'verifying' || next.phase === 'loading'
          timer = setTimeout(
            poll,
            active ? STATUS_POLL_MS : IDLE_POLL_MS,
          )
        } catch (failure) {
          if (!controller.signal.aborted) {
            setError(message({ error: failure }))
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

  const act = async ({ request }: { request: typeof readStatus }) => {
    setPending(true)
    setError('')

    try {
      setStatus(await request({ signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }))
      setRefresh(current => current + 1)
    } catch (failure) {
      setError(message({ error: failure }))
    } finally {
      setPending(false)
      closeConfirmDelete()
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
          refresh={() => act({ request: readStatus })}
        />
      </div>
      <ul aria-label="Voice models" className="m-0 w-full list-none px-5 py-0">
        <li aria-label={installedLabel} className="flex items-center justify-between gap-3 py-2">
          <div className="min-w-0">
            <p className="m-0 text-ui font-medium">{status?.model.name ?? 'Cohere Transcribe 2 (Q8)'}</p>
            <p role="status" className="m-0 text-meta text-muted">{status ? `${modelSize} · ${modelLicense}` : 'Checking…'}</p>
          </div>
          {status && canDownload && !installed && (
            <ProgressRing value={busy ? percentage : undefined} label="Downloading voice model">
              <IconButton
                icon="download"
                label="Download model"
                title="Download model"
                disabled={pending || busy}
                onClick={() => act({ request: startDownload })}
              />
            </ProgressRing>
          )}
          {canDelete && installed && (
            <IconButton
              icon="trash"
              label="Delete model"
              title="Delete model"
              disabled={pending || busy}
              onClick={() => toggleConfirmDelete()}
            />
          )}
        </li>
      </ul>
      {status?.error && <p role="alert" className="px-5 text-meta text-red">{status.error}</p>}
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
        <Dialog title="Delete voice model?" close={() => closeConfirmDelete()}>
          <p>
            This removes {status?.model.name} from the server’s cache.
            {!value.serverUrl && 'Other apps, including Handy, will need to download it again.'}
          </p>
          <Button
            variant="primary"
            disabled={pending}
            onClick={() => act({ request: deleteModel })}
          >Delete model
          </Button>
          <Button disabled={pending} onClick={() => closeConfirmDelete()}>Cancel</Button>
        </Dialog>
      )}
    </SettingStack>
  )
}
