import { useEffect, useRef, useState } from 'react'
import type { MemoryFile } from '#memory/files.ts'
import type { Command } from '#web-connection/connection.ts'
import { receiveValue, useCachedList } from '#web-shared/cached-list.ts'
import { useStableActions } from '#web-shared/stable.ts'

const AUTOSAVE_MS = 800

async function sha256({ text }: { text: string }): Promise<string> {
  const hash = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(text),
  )

  return Array.from(
    new Uint8Array(hash),
    byte => byte.toString(16).padStart(
      2,
      '0',
    ),
  ).join('')
}

interface Draft {
  text: string
  base: string
}

const unsavedDrafts = new Map<string, Draft>()

export function useMemoryText({
  file,
  entry,
  command,
  connected,
  notify,
}: {
  file: string
  entry?: MemoryFile
  command: Command
  connected: boolean
  notify({ text }: { text: string }): void
}) {
  const [
    draft,
    setDraft,
  ] = useState(() => unsavedDrafts.get(file))
  const [
    saving,
    setSaving,
  ] = useState(false)
  const [
    saveError,
    setError,
  ] = useState('')
  const key = `memory-text:${file}`
  const revision = entry?.revision
  const readRevision = useRef(revision)
  const list = useCachedList<string>({
    key,
    connected: connected && !saving,
    open: true,
    fetch: async () => String((await command({
      name: 'memory',
      args: [
        'read',
        file,
      ],
    })).text ?? ''),
  })
  const loaded = list.value
  const error = saveError || list.error || ''

  useEffect(
    () => {
      if (readRevision.current !== revision) {
        readRevision.current = revision
        list.reload()
      }
    },
    [revision],
  )

  const draftAtClose = useRef<Draft>(undefined)
  const changedUnderEdits = !!draft && loaded !== undefined && loaded !== draft.base

  const save = async ({
    text,
    base,
  }: Draft) => {
    setSaving(true)
    setError('')

    try {
      await command({
        name: 'memory',
        args: [
          'save',
          file,
          text,
          await sha256({ text: base }),
        ],
      })
      unsavedDrafts.delete(file)
      receiveValue({
        key,
        value: text,
      })
      setDraft(current => !current || current.text === text ? undefined : {
        ...current,
        base: text,
      })
      const typedDuringSave = draftAtClose.current

      if (typedDuringSave && typedDuringSave.text !== text) {
        await save({
          text: typedDuringSave.text,
          base: text,
        })
      }
    } catch (failure) {
      const {
        message,
        code,
      } = failure as Error & { code?: string }
      unsavedDrafts.set(
        file,
        {
          text: draftAtClose.current?.text ?? text,
          base,
        },
      )

      if (draftAtClose.current) {
        notify({ text: `${message}. Open it again to find your text.` })
      } else if (code !== 'REVISION_CONFLICT') {
        setError(message)
      }
    } finally {
      setSaving(false)
    }
  }

  const canSave = !changedUnderEdits && !saving && !error && connected
  useEffect(
    () => {
      if (!draft || !canSave) {
        return
      }

      const timer = setTimeout(
        () => void save(draft),
        AUTOSAVE_MS,
      )

      return () => clearTimeout(timer)
    },
    [
      canSave,
      draft,
    ],
  )

  const { finish } = useStableActions({
    actions: {
      finish() {
        if (!draft) {
          unsavedDrafts.delete(file)

          return
        }

        draftAtClose.current = draft

        if (changedUnderEdits) {
          unsavedDrafts.set(
            file,
            draft,
          )
        } else if (!saving) {
          void save(draft)
        }
      },
    },
  })
  useEffect(
    () => {
      draftAtClose.current = undefined

      return finish
    },
    [finish],
  )

  return {
    text: draft?.text ?? loaded,
    saved: loaded,
    error,
    changedUnderEdits,
    keepMine: () => draft && !saving && save({
      text: draft.text,
      base: loaded ?? '',
    }),
    edit({ text }: { text: string }) {
      setError('')
      setDraft(current => text === loaded && !saving ? undefined : {
        text,
        base: current?.base ?? loaded ?? '',
      })
    },
    takeFile() {
      unsavedDrafts.delete(file)
      setDraft(undefined)
    },
  }
}
