import { useEffect, useState } from 'react'
import type { MemoryFile } from '#memory/files.ts'
import { ARCHIVE_FILE, OWNER_FILE } from '#memory/names.ts'
import type { Command } from '#web-app/connection.ts'
import { SettingsFrame, SettingsSection } from '#web-settings/settings-frame.tsx'
import { Button, Textarea } from '#web-shared/ui/controls.tsx'
import { ErrorBanner } from '#web-shared/ui/status-message.tsx'
import { SettingsRows } from '#web-shared/ui/setting-row.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'

const GROUPS = [
  {
    id: 'owner',
    label: 'Owner',
    icon: 'you',
  },
  {
    id: 'poleis',
    label: 'Poleis',
    icon: 'world',
  },
  {
    id: 'projects',
    label: 'Projects',
    icon: 'project',
  },
  {
    id: 'titans',
    label: 'Titans',
    icon: 'titan',
  },
  {
    id: 'archive',
    label: 'Archive',
    icon: 'file',
  },
  {
    id: 'other',
    label: 'Other',
    icon: 'file',
  },
] as const

const groupOf = ({ file }: { file: string }) => {
  if (file === OWNER_FILE) {
    return 'owner'
  }

  if (file === ARCHIVE_FILE) {
    return 'archive'
  }

  const folder = file.split('/')[0]

  return GROUPS.some(group => group.id === folder) && file.includes('/') ? folder : 'other'
}

const sizeLabel = ({ bytes }: { bytes: number }) => bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`

type Draft = {
  text: string
  base: string
}

function MemoryEditor({
  file,
  changed,
  bytes,
  revision,
  command,
  connected,
  close,
}: {
  file: string
  changed?: number
  bytes?: number
  revision?: string
  command: Command
  connected: boolean
  close(): void
}) {
  const [
    loaded,
    setLoaded,
  ] = useState<string>()
  const [
    draft,
    setDraft,
  ] = useState<Draft>()
  const [
    saving,
    setSaving,
  ] = useState(false)
  const [
    readError,
    setReadError,
  ] = useState('')
  const [
    saveError,
    setSaveError,
  ] = useState('')

  useEffect(
    () => {
      if (!connected || saving) {
        return
      }

      let current = true
      command({
        name: 'memory',
        args: [
          'read',
          file,
        ],
      }).then(
        receipt => {
          if (current) {
            setLoaded(String(receipt.text ?? ''))
            setReadError('')
          }
        },
        (failure: Error) => {
          if (current) {
            setReadError(failure.message)
          }
        },
      )

      return () => {
        current = false
      }
    },
    [
      file,
      changed,
      bytes,
      revision,
      connected,
      command,
      saving,
    ],
  )

  const edit = ({ text }: { text: string }) => setDraft(current => {
    if (text === loaded && !saving) {
      return undefined
    }

    return {
      text,
      base: current?.base ?? loaded ?? '',
    }
  })

  const save = async () => {
    if (!draft || saving) {
      return
    }

    const { text } = draft
    setSaving(true)
    setSaveError('')

    try {
      await command({
        name: 'memory',
        args: [
          'save',
          file,
          text,
        ],
      })
      setLoaded(text)
      setDraft(current => {
        if (!current || current.text === text) {
          return undefined
        }

        return {
          ...current,
          base: text,
        }
      })
    } catch (failure) {
      setSaveError((failure as Error).message)
    } finally {
      setSaving(false)
    }
  }

  const shown = draft?.text ?? loaded ?? ''
  const changedUnderEdits = !!draft && loaded !== undefined && loaded !== draft.base
  const status = saving ? 'Saving…' : draft ? 'Unsaved changes' : ''
  const error = saveError || readError

  return (
    <SettingsFrame title={file}>
      <div className="mt-4 flex items-center gap-2">
        <Button variant="surface" onClick={close}>
          <Icon name="chevron_left" size={ICON_SIZE.inline} />
          All files
        </Button>
        <span className="ml-auto text-meta text-muted" role="status">{status}</span>
        <Button variant="primary" disabled={!draft || saving || !connected} onClick={() => void save()}>Save</Button>
      </div>
      {changedUnderEdits && <p className="mt-3 text-ui text-muted" role="status">This file changed on disk while you edited it. Save replaces it with your text.</p>}
      {error && <div className="mt-3"><ErrorBanner role="alert">{error}</ErrorBanner></div>}
      <Textarea
        className="mt-3 min-h-80 font-mono"
        aria-label={`${file} text`}
        value={shown}
        disabled={loaded === undefined}
        spellCheck={false}
        onChange={event => edit({ text: event.currentTarget.value })}
      />
    </SettingsFrame>
  )
}

export function MemoryPage({
  files,
  command,
  connected,
}: {
  files: MemoryFile[]
  command: Command
  connected: boolean
}) {
  const [
    open,
    setOpen,
  ] = useState<string>()

  if (open) {
    const entry = files.find(entry => entry.file === open)

    return (
      <MemoryEditor
        key={open}
        file={open}
        changed={entry?.changed}
        bytes={entry?.bytes}
        revision={entry?.revision}
        command={command}
        connected={connected}
        close={() => setOpen(undefined)}
      />
    )
  }

  const listed = files.some(entry => entry.file === OWNER_FILE) ? files : [
    {
      file: OWNER_FILE,
      bytes: 0,
      changed: 0,
      revision: '',
    },
    ...files,
  ]
  const groups = GROUPS.map(group => ({
    ...group,
    files: listed.filter(entry => groupOf({ file: entry.file }) === group.id),
  })).filter(group => group.files.length)

  return (
    <SettingsFrame title="Memory">
      {groups.map(group => (
        <SettingsSection
          key={group.id}
          id={`memory-${group.id}`}
          label={group.label}
          icon={group.icon}
        >
          <SettingsRows className="flex flex-col p-1.5">
            {group.files.map(entry => (
              <Button key={entry.file} variant="menu-choice" onClick={() => setOpen(entry.file)}>
                <span>{entry.file}</span>
                <span className="flex-none! text-meta text-muted">{sizeLabel({ bytes: entry.bytes })}</span>
              </Button>
            ))}
          </SettingsRows>
        </SettingsSection>
      ))}
    </SettingsFrame>
  )
}
