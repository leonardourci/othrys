import { useEffect, useRef, useState } from 'react'
import type { MemoryFile } from '#memory/files.ts'
import type { Command } from '#web-app/connection.ts'

const AUTOSAVE_MS = 800

interface Draft {
  text: string
  base: string
}

// Text typed over a file that changed on disk stays here when its window closes, until the owner decides.
const undecided = new Map<string, Draft>()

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
    loaded,
    setLoaded,
  ] = useState<string>()
  const [
    draft,
    setDraft,
  ] = useState(() => undecided.get(file))
  const [
    saving,
    setSaving,
  ] = useState(false)
  const [
    error,
    setError,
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
      entry?.revision,
      connected,
      command,
      saving,
    ],
  )

  const isClosed = useRef(false)
  const changedUnderEdits = !!draft && loaded !== undefined && loaded !== draft.base

  const save = async ({ base }: { base: string }) => {
    if (!draft || saving) {
      return
    }

    const { text } = draft
    setSaving(true)
    setError('')

    try {
      await command({
        name: 'memory',
        args: [
          'save',
          file,
          text,
          base,
        ],
      })
      undecided.delete(file)
      setLoaded(text)
      setDraft(current => !current || current.text === text ? undefined : {
        ...current,
        base: text,
      })
    } catch (failure) {
      const {
        message,
        code,
      } = failure as Error & { code?: string }

      if (code === 'REVISION_CONFLICT') {
        undecided.set(
          file,
          draft,
        )

        if (isClosed.current) {
          notify({ text: `${message}. Open it again to keep your text or take the new one.` })
        }
      } else {
        setError(message)
        notify({ text: message })
      }
    } finally {
      // Reads the file again, so a save the file refused shows both texts.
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
    // Each keystroke makes a new draft, which starts the pause again.
    [
      canSave,
      draft,
    ],
  )

  return {
    text: draft?.text ?? loaded,
    error,
    changedUnderEdits,
    keepMine: () => save({ base: loaded ?? '' }),
    edit({ text }: { text: string }) {
      setError('')
      setDraft(current => text === loaded && !saving ? undefined : {
        text,
        base: current?.base ?? loaded ?? '',
      })
    },
    takeFile() {
      undecided.delete(file)
      setDraft(undefined)
    },
    finish() {
      isClosed.current = true

      if (!draft) {
        return
      }

      if (changedUnderEdits) {
        undecided.set(
          file,
          draft,
        )
      } else {
        void save(draft)
      }
    },
  }
}
