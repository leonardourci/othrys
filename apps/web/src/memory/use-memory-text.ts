import { useEffect, useRef, useState } from 'react'
import type { MemoryFile } from '#memory/files.ts'
import type { Command } from '#web-connection/connection.ts'
import { receiveValue, useCachedList } from '#web-shared/cached-list.ts'
import { useStableActions } from '#web-shared/stable.ts'
import { markUnfinished } from '#web-shared/unfinished.ts'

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

const keepDraft = ({
  file,
  draft,
}: {
  file: string
  draft?: Draft
}) => {
  if (draft) {
    unsavedDrafts.set(
      file,
      draft,
    )
  } else {
    unsavedDrafts.delete(file)
  }

  markUnfinished({
    owner: unsavedDrafts,
    finished: unsavedDrafts.size === 0,
  })
}

const memoryTextKey = ({ file }: { file: string }) => `memory-text:${file}`

export function receiveMemoryText({
  file,
  text,
}: {
  file: string
  text: string
}) {
  receiveValue({
    key: memoryTextKey({ file }),
    value: text,
  })
}

export function useMemoryText({
  file,
  entry,
  command,
  connected,
  notify,
}: {
  file: string
  entry?: Pick<MemoryFile, 'revision'>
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
  const key = memoryTextKey({ file })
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
    () => keepDraft({
      file,
      draft,
    }),
    [
      draft,
      file,
    ],
  )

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
      receiveValue({
        key,
        value: text,
      })
      setDraft(current => !current || current.text === text ? undefined : {
        ...current,
        base: text,
      })
      const closedWith = draftAtClose.current

      if (closedWith) {
        const typedDuringSave = closedWith.text === text ? undefined : {
          text: closedWith.text,
          base: text,
        }
        keepDraft({
          file,
          draft: typedDuringSave,
        })

        if (typedDuringSave) {
          await save(typedDuringSave)
        }
      }
    } catch (failure) {
      const {
        message,
        code,
      } = failure as Error & { code?: string }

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
        draftAtClose.current = draft

        if (draft && !changedUnderEdits && !saving) {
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
    saving,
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
    takeFile: () => setDraft(undefined),
  }
}
