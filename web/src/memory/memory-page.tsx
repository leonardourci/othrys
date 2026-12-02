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

// The owner's edits, and the file's text when the first of them was made, so a change on disk under them can be named.
type Draft = {
  text: string
  base: string
}

function MemoryEditor({
  file,
  changed,
  command,
  connected,
  close,
}: {
  file: string
  changed?: number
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
    error,
    setError,
  ] = useState('')

  // Reads the file again whenever it changes on disk, by this page or anyone else.
  useEffect(
    () => {
      if (!connected) {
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
            setError('')
          }
        },
        (failure: Error) => {
          if (current) {
            setError(failure.message)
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
      connected,
      command,
    ],
  )

  const edit = ({ text }: { text: string }) => setDraft(current => {
    if (text === loaded) {
      return undefined
    }

    return {
      text,
      base: current?.base ?? loaded ?? '',
    }
  })

  const save = async () => {
    if (!draft) {
      return
    }

    const { text } = draft
    setSaving(true)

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
      // Text typed while the save was on its way stays unsaved, now over the saved text.
      setDraft(current => {
        if (!current || current.text === text) {
          return undefined
        }

        return {
          ...current,
          base: text,
        }
      })
      setError('')
    } catch (failure) {
      setError((failure as Error).message)
    } finally {
      setSaving(false)
    }
  }

  const shown = draft?.text ?? loaded ?? ''
  const changedUnderEdits = !!draft && loaded !== undefined && loaded !== draft.base
  const status = saving ? 'Saving…' : draft ? 'Unsaved changes' : ''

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

// Memory: the Markdown files under the home's memory folder, grouped, each opened in a plain editor.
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
    return (
      <MemoryEditor
        key={open}
        file={open}
        changed={files.find(entry => entry.file === open)?.changed}
        command={command}
        connected={connected}
        close={() => setOpen(undefined)}
      />
    )
  }

  // The owner's file is always offered, so it can be started from the page.
  const listed = files.some(entry => entry.file === OWNER_FILE) ? files : [
    {
      file: OWNER_FILE,
      bytes: 0,
      changed: 0,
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
