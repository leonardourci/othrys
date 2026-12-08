import { useEffect, useState } from 'react'
import { useStore } from 'zustand'
import type { ComposerDraft } from '#titan/drafts/model.ts'
import type { Command } from '#web-app/connection.ts'
import { log } from '#web-app/log.ts'
import { createDraftStore } from './draft-store.ts'
import { cachedDraft } from './draft-cache.ts'
import { legacyComments } from './comment-storage.ts'

export type ChatDrafts = ReturnType<typeof createDraftStore>
const entries = new Map<string, {
  drafts: ChatDrafts
  command: Command
}>()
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

export function useDraftSnapshot({ drafts }: { drafts: ChatDrafts }) {
  return useStore(drafts.settled)
}

export function useChatDrafts({
  titanId,
  chat,
  commentsKey,
  command,
  connected,
  text = '',
}: {
  titanId: string
  chat: string
  commentsKey: string
  command: Command
  connected: boolean
  text?: string
}) {
  const key = draftKey({
    titanId,
    chat,
  })
  const [entry] = useState(() => {
    const existing = entries.get(key)

    if (existing) {
      return existing
    }

    const failed = ({ error }: { error: unknown }) => log({
      level: 'error',
      operation: 'page.draft-save',
      titanId,
      error,
    })
    const entry: {
      command: Command
      drafts: ChatDrafts
    } = {
      command,
      drafts: createDraftStore({
        initial: incoming.get(key),
        save: async ({ draft }) => {
          const receipt = await entry.command({
            name: 'draft',
            args: [
              chat,
              JSON.stringify(draft),
            ],
          })

          return receipt.draft as ComposerDraft
        },
        cache: ({ draft }) => {
          cachedDraft({
            key,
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
        const draft = await cachedDraft({ key })

        if (draft) {
          entry.drafts.restore({ draft })
        }
      } catch (error) {
        failed({ error })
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
            key,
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
  entry.command = command
  const { drafts } = entry
  useEffect(
    () => {
      drafts.connect({ connected })
    },
    [
      drafts,
      connected,
    ],
  )
  useEffect(
    () => {
      addEventListener(
        'pagehide',
        drafts.flush,
      )

      return () => {
        removeEventListener(
          'pagehide',
          drafts.flush,
        )
        drafts.flush()
      }
    },
    [drafts],
  )

  return drafts
}
