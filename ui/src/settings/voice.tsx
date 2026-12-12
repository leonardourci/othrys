import { Form } from '#web-shared/ui/form.tsx'
import { useEffect, useState, type ReactNode } from 'react'
import { DEFAULT_VOICE, VOICE_IDLE_OPTIONS, VOICE_MODEL, type VoiceIdle, type VoiceSettings, type VoiceStatus } from '#voice/model.ts'
import { Button, Input, Select } from '#web-shared/ui/controls.tsx'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { SettingField, SettingStack } from '#web-shared/ui/setting-row.tsx'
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

function VoiceField({
  label,
  children,
}: {
  label: string
  children: ReactNode
}) {
  return <SettingField><span className="text-ui font-medium">{label}</span>{children}</SettingField>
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
    draftUrl,
    setDraftUrl,
  ] = useState<string>()
  const [
    draftModel,
    setDraftModel,
  ] = useState<string>()
  const [
    refresh,
    setRefresh,
  ] = useState(0)
  const serverUrl = draftUrl ?? value.serverUrl
  const model = draftModel ?? value.model
  const busy = status?.phase === 'downloading' || status?.phase === 'verifying' || status?.phase === 'loading'
  const canDownload = status?.capabilities?.download !== false
  const canDelete = status?.capabilities?.delete !== false
  const canManage = canDownload || canDelete
  const percentage = status?.totalBytes
    ? Math.floor(status.downloadedBytes / status.totalBytes * 100)
    : 0
  const phase = status?.phase === 'downloading' ? `Downloading ${percentage}%` : status?.phase
  const installed = status?.model.installed
  const modelSize = status ? `${(status.model.bytes / 1_000_000_000).toFixed(2)} GB` : ''
  const modelLicense = status?.model.license ?? 'License not reported'
  const cacheNote = value.serverUrl ? '' : 'Shared with other apps that use the Hugging Face cache.'
  const installedLabel = installedModelLabel({ status })
  const privacy = value.serverUrl
    ? 'Audio is sent to your configured server.'
    : 'Audio is removed after transcription.'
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
          const active = next.phase === 'downloading' || next.phase === 'verifying' || next.phase === 'loading'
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
    <SettingStack>
      <SettingField>
        <Select
          label="Voice model"
          value={value.model}
          options={[
            {
              value: VOICE_MODEL,
              label: 'Cohere Transcribe 2 (Q8)',
            },
          ]}
          onChange={({ value: model }) => change({ patch: { model } })}
        />
        <p role="status">{installedLabel}{busy ? ` · ${phase}` : ''}</p>
        {canManage && <p className="text-meta text-muted">{modelSize} · {modelLicense} · {cacheNote}</p>}
        <div className="flex flex-wrap gap-2">
          {status && canDownload && !installed && (
            <Button
              variant="surface"
              disabled={pending || busy}
              onClick={() => act({
                action: 'download',
                method: 'POST',
              })}
            >Download model
            </Button>
          )}
          {canDelete && installed && (
            <Button variant="surface" disabled={pending || busy} onClick={() => setConfirmDelete(true)}>
              Delete model
            </Button>
          )}
          <Button variant="surface" disabled={pending} onClick={() => setRefresh(current => current + 1)}>
            Refresh status
          </Button>
        </div>
        {status?.error && <p role="alert" className="text-meta text-red">{status.error}</p>}
        {error && <p role="alert" className="text-meta text-red">{error}</p>}
      </SettingField>
      <VoiceField label="Server">
        <Form
          className="flex flex-wrap gap-2"
          submit={async () => {
            const saved = await change({
              patch: {
                serverUrl: serverUrl.trim(),
                model: serverUrl.trim() ? model : DEFAULT_VOICE.model,
              },
            })

            if (saved) {
              setDraftUrl(undefined)
              setDraftModel(undefined)
            }
          }}
        >
          <Input
            aria-label="Voice server URL"
            placeholder="Bundled server"
            value={serverUrl}
            onChange={event => setDraftUrl(event.target.value)}
            spellCheck={false}
          />
          {serverUrl && (
            <Input
              aria-label="Custom voice server model"
              value={model}
              onChange={event => setDraftModel(event.target.value)}
              spellCheck={false}
            />
          )}
          <Button type="submit" variant="surface" disabled={serverUrl === value.serverUrl && model === value.model}>Save server</Button>
        </Form>
        <p className="text-meta text-muted">Leave the server address empty to use the bundled server. {privacy}</p>
      </VoiceField>
      <VoiceField label="Spoken language">
        <Select
          label="Spoken language"
          value={value.language}
          options={LANGUAGES}
          onChange={({ value: language }) => change({ patch: { language } })}
        />
      </VoiceField>
      <VoiceField label="Unload model after">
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
      </VoiceField>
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
