import { createStore } from 'zustand'
import { newerDraft, type ComposerDraft, type DraftComment } from '#chat/drafts/model.ts'
import { taskMentions } from '#chat/mentions.ts'

const SAVE_PAUSE_MS = 500
const mentionedTasks = ({ text }: { text: string }) =>
  [...new Set(taskMentions({ text }).map(mention => mention.id))].sort().join('\n')

export function createDraftStore({
  initial,
  save,
  cache,
  failed,
}: {
  initial?: ComposerDraft
  save({ draft }: { draft: ComposerDraft }): Promise<ComposerDraft>
  cache({ draft }: { draft: ComposerDraft }): void
  failed({ error }: { error: unknown }): void
}) {
  const live = createStore<ComposerDraft>(() => initial ?? {
    text: '',
    comments: [],
    edited: 0,
    id: '',
  })
  const settled = createStore(() => live.getState())
  const queueEdit = createStore<{
    id: string
    session: string
    original: string
    text: string
    nextSave: number
    acknowledged: number
    pending: number
  } | null>(() => null)
  let dirty = false
  let online = false
  let saving = false
  let reconnectedDuringSave = false
  let destination = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const publish = () => settled.setState(
    live.getState(),
    true,
  )

  const receive = ({ draft }: { draft: ComposerDraft }) => {
    const current = live.getState()
    const newer = newerDraft({
      incoming: draft,
      current,
    })
    const fileEdit = !dirty && draft.id === current.id && draft.edited === current.edited
      && JSON.stringify(draft) !== JSON.stringify(current)

    if (!newer && !fileEdit) {
      return
    }

    live.setState(
      draft,
      true,
    )
    dirty = false
    clearTimeout(timer)
    timer = undefined
    publish()
    cache({ draft })
  }

  const flush = () => {
    clearTimeout(timer)
    timer = undefined
    publish()

    if (!dirty) {
      return
    }

    const draft = live.getState()
    cache({ draft })

    if (!online || saving) {
      return
    }

    saving = true
    reconnectedDuringSave = false
    const savedDestination = destination
    save({ draft }).then(saved => {
      if (savedDestination !== destination) {
        return
      }

      const current = live.getState()
      const acknowledgesLocalEdit = dirty && current.id === draft.id

      if (acknowledgesLocalEdit) {
        dirty = false
      }

      if (acknowledgesLocalEdit || newerDraft({
        incoming: saved,
        current,
      })) {
        receive({ draft: saved })
      }
    })
      .catch(error => failed({ error }))
      .finally(() => {
        saving = false

        const needsSave = savedDestination !== destination || reconnectedDuringSave
          || live.getState().id !== draft.id

        if (dirty && needsSave && timer === undefined) {
          flush()
        }
      })
  }

  const write = ({
    text,
    comments,
    structural = false,
  }: {
    text: string
    comments: DraftComment[]
    structural?: boolean
  }) => {
    const current = live.getState()

    if (text === current.text && JSON.stringify(comments) === JSON.stringify(current.comments)) {
      return
    }

    live.setState(
      {
        text,
        comments,
        edited: Math.max(
          Date.now(),
          current.edited + 1,
        ),
        id: crypto.randomUUID(),
      },
      true,
    )
    dirty = true

    if (structural || mentionedTasks({ text }) !== mentionedTasks({ text: current.text })) {
      publish()
    }

    clearTimeout(timer)
    timer = setTimeout(
      flush,
      SAVE_PAUSE_MS,
    )
  }

  return {
    queueEdit,
    read: live.getState,
    subscribe: live.subscribe,
    settled,
    flush,
    receive,
    restore: ({ draft }: { draft: ComposerDraft }) => {
      if (!newerDraft({
        incoming: draft,
        current: live.getState(),
      })) {
        return
      }

      live.setState(
        draft,
        true,
      )
      dirty = true
      publish()
      flush()
    },
    connect: ({
      connected,
      rebound = false,
    }: {
      connected: boolean
      rebound?: boolean
    }) => {
      if (rebound) {
        destination += 1
        dirty = !!live.getState().id
      }

      const reconnecting = connected && (!online || rebound)
      online = connected

      if (reconnecting) {
        reconnectedDuringSave = saving
        flush()
      }
    },
    setDraft: ({ text }: { text: string }) => write({
      text,
      comments: live.getState().comments,
    }),
    setComments: ({ items }: { items: DraftComment[] }) => write({
      text: live.getState().text,
      comments: items,
      structural: true,
    }),
    editComment: ({
      id,
      text,
    }: {
      id: string
      text: string
    }) => write({
      text: live.getState().text,
      comments: live.getState().comments.map(comment => comment.id === id ? {
        ...comment,
        text,
      } : comment),
    }),
  }
}

export function watchDraftLifecycle({ drafts }: { drafts: { flush(): void } }) {
  const hidden = () => {
    if (document.visibilityState === 'hidden') {
      drafts.flush()
    }
  }

  window.addEventListener(
    'pagehide',
    drafts.flush,
  )
  document.addEventListener(
    'visibilitychange',
    hidden,
  )

  return () => {
    window.removeEventListener(
      'pagehide',
      drafts.flush,
    )
    document.removeEventListener(
      'visibilitychange',
      hidden,
    )
    drafts.flush()
  }
}
