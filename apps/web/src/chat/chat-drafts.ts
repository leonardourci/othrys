import { useEffect, useRef, useState } from 'react'
import { useStore } from 'zustand'
import { draftValue, type ComposerDraft } from '#chat/drafts/model.ts'
import type { Command } from '#web-connection/connection.ts'
import { log } from '#web-app/log.ts'
import { createDraftStore, watchDraftLifecycle } from './draft-store.ts'
import { cachedDraft } from './draft-cache.ts'
import { legacyComments } from './comment-storage.ts'

export type ChatDrafts = ReturnType<typeof createDraftStore>
interface DraftEntry {
  drafts: ChatDrafts
  key: string
  cacheKey: string
  chat: string
  titanId: string
  command: Command
}
const pendingEditors = new Set<symbol>()
const entries = new Map<string, DraftEntry>()
const incoming = new Map<string, ComposerDraft>()

function draftKey({
  titanId,
  chat,
}: {
  titanId: string
  chat: string
}) {
  const installation = document.querySelector<HTMLMetaElement>('meta[name=othrys-installation]')?.content ?? ''

  return `${location.origin}:${installation}:${titanId}:${chat}`
}

export function receiveDrafts({
  titanId,
  drafts = {},
}: {
  titanId: string
  drafts?: Record<string, ComposerDraft>
}) {
  for (const [
    chat,
    draft,
  ] of Object.entries(drafts)) {
    const key = draftKey({
      titanId,
      chat,
    })

    if (incoming.get(key) === draft) {
      continue
    }

    incoming.set(
      key,
      draft,
    )
    entries.get(key)?.drafts.receive({ draft })
  }
}

export const openDrafts = ({
  titanId,
  chat,
}: {
  titanId: string
  chat: string
}): ChatDrafts | undefined => entries.get(draftKey({
  titanId,
  chat,
}))?.drafts

export function retainChatEdit(): () => void {
  const editor = Symbol()
  pendingEditors.add(editor)

  return () => {
    pendingEditors.delete(editor)
  }
}

export function hasChatDrafts(): boolean {
  if (pendingEditors.size > 0) {
    return true
  }

  return [...entries.values()].some(({ drafts }) => {
    const draft = drafts.read()

    return draft.text.trim().length > 0 || draft.comments.length > 0
  })
}

export function useDraftSnapshot({ drafts }: { drafts: ChatDrafts }) {
  return useStore(drafts.settled)
}

export function useChatDrafts({
  titanId,
  chat,
  identity = chat,
  commentsKey,
  command,
  connected,
  text = '',
}: {
  titanId: string
  chat: string
  identity?: string
  commentsKey: string
  command: Command
  connected: boolean
  text?: string
}) {
  const key = draftKey({
    titanId,
    chat,
  })
  const cacheKey = draftKey({
    titanId,
    chat: identity,
  })
  const [entry] = useState(() => {
    const existing = entries.get(key)

    if (existing) {
      return existing
    }

    const failed = ({ error }: { error: unknown }) => log({
      level: 'error',
      operation: 'page.draft-save',
      titanId: entry.titanId,
      error,
    })
    const entry: DraftEntry = {
      command,
      key,
      cacheKey,
      chat,
      titanId,
      drafts: createDraftStore({
        initial: incoming.get(key),
        save: async ({ draft }) => {
          const receipt = await entry.command({
            name: 'draft',
            args: [
              entry.chat,
              JSON.stringify(draft),
            ],
          })

          const saved = draftValue({ value: receipt.draft })

          if (!saved) {
            throw new Error('Draft save receipt is missing a valid draft')
          }

          return saved
        },
        cache: ({ draft }) => {
          cachedDraft({
            key: entry.cacheKey,
            draft,
          }).catch(error => failed({ error }))
        },
        failed,
      }),
    }
    entries.set(
      key,
      entry,
    )

    const restore = async () => {
      try {
        const draft = await cachedDraft({ key: cacheKey })

        if (draft && entry.cacheKey === cacheKey) {
          entry.drafts.restore({ draft })
        }
      } catch (error) {
        failed({ error })
      }

      if (entry.cacheKey !== cacheKey) {
        return
      }

      if (text && !entry.drafts.read().id) {
        entry.drafts.setDraft({ text })
      }

      try {
        const legacy = legacyComments({ key: commentsKey })

        if (legacy.comments.length) {
          const current = entry.drafts.read()
          const migrated = legacy.comments.filter(comment =>
            !current.comments.some(item => item.id === comment.id))
          entry.drafts.setComments({
            items: [
              ...current.comments,
              ...migrated,
            ],
          })
          const saved = await cachedDraft({
            key: entry.cacheKey,
            draft: entry.drafts.read(),
          })

          const recoveredAllComments = saved && legacy.comments.every(comment =>
            saved.comments.some(item => item.id === comment.id))

          if (recoveredAllComments) {
            legacy.clear()
          }
        } else {
          legacy.clear()
        }
      } catch (error) {
        failed({ error })
      }
    }

    restore().catch(error => failed({ error }))

    return entry
  })

  if (entry.key !== key) {
    entries.delete(entry.key)
    entry.key = key
    entries.set(
      key,
      entry,
    )
  }

  entry.cacheKey = cacheKey
  entry.command = command
  entry.chat = chat
  entry.titanId = titanId
  const { drafts } = entry
  const restoredKey = useRef({
    key,
    cacheKey,
  })
  const connectedKey = useRef(key)
  useEffect(
    () => {
      if (restoredKey.current.key === key && restoredKey.current.cacheKey === cacheKey) {
        return
      }

      restoredKey.current = {
        key,
        cacheKey,
      }
      const remote = incoming.get(key)

      if (remote) {
        drafts.receive({ draft: remote })
      }

      cachedDraft({ key: cacheKey }).then(saved => {
        if (saved && entry.key === key && entry.cacheKey === cacheKey) {
          drafts.restore({ draft: saved })
        }
      })
        .catch(error => log({
          level: 'error',
          operation: 'page.draft-save',
          titanId: entry.titanId,
          error,
        }))
    },
    [
      entry,
      key,
      cacheKey,
      drafts,
    ],
  )
  useEffect(
    () => {
      drafts.connect({
        connected,
        rebound: connectedKey.current !== key,
      })
      connectedKey.current = key
    },
    [
      drafts,
      connected,
      key,
    ],
  )
  useEffect(
    () => watchDraftLifecycle({ drafts }),
    [drafts],
  )

  return drafts
}
