import { noteIds } from '#chat/note-reference.ts'
import { savedNotes } from '#chat/saved-notes.ts'
import { joinMessageParts } from '#chat/message-parts.ts'
import { taskReplyRemovals } from '#chat/transcripts-task.ts'
import { readLogTool } from '#chat/log-rows.ts'
import { TitanError } from '#store/errors.ts'
import { threadDelta, type ThreadDelta } from '#chat/thread-delta.ts'
import { statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { nativeHome } from '#store/native-home.ts'
import { createTitanThreadView, titanThreadView } from '#chat/thread-view.ts'
import { joinLatest, mergeThreadPages, retainThreadPages, type ThreadBoundary } from '#chat/thread-history.ts'
import { effectiveView } from '#settings/store.ts'
import { traces } from '#preferences/view.ts'
import { basename, dirname } from 'node:path'
import { TITAN_CARD } from '#titan/identity.ts'
import { cardSessionId } from '#workers/session-attachments.ts'
import { appendChat, chatDir, chatLogPath } from '#chat/log.ts'
import { captureCurrentChat, shownChat } from '#chat/log-capture.ts'
import { readThread, threadAction, threadPath, type ThreadPage } from '#chat/transcripts-read.ts'
import { wireThread } from '#chat/thread-wire.ts'
import type { Card } from '#tasks/model.ts'
import { background } from '#app/background.ts'
import { log } from '#diagnostics/diagnostics.ts'
import type { createHost } from '#workers/hosting/host.ts'
import { LATEST_DELAY_MS } from './latest-feed.ts'
import type { EventType, TitanEvent, TitanState } from '#store/model.ts'
import type { TitanClient, ServerMessage } from './server-transport.ts'
import { watchPath, type PathWatch } from '#store/watch.ts'
import { recordPush } from '#diagnostics/push-totals.ts'

const LIVE_TEXT_DELAY_MS = 80
const CAPTURE_WAIT_MS = 250

interface PreparedThread {
  thread: ThreadPage
  signature?: string
  delta?: ThreadDelta
}

export type Subscription = {
  card: string
  history?: ThreadPage
  thinking?: boolean
  base?: {
    signature: string
    page: ThreadPage
    project?: ReturnType<typeof createTitanThreadView>
  }
  client?: TitanClient
  restoring?: number
  refreshPending?: boolean
  view?: {
    id: string
    version: number
  }
  path?: string
  watcher?: { close(): unknown }
  // The card titles the Titan thread was last built from.
  titles?: Record<string, string>
  // The last page the tab accepted, apart from the seq it was read at.
  sent?: string
  // The last page versioned for the tab, which the next delta is computed from.
  versioned?: ThreadPage
  readVersion?: number
  loggedChatIds?: Set<string>
}

// The events that can change what titanThreadView shows: anything on Titan's own card, its messages,
// operations and settings, the columns and view, the compactions and upgrades that hold messages,
// and a new title for a card it names.
export function changesTitanThread({
  event,
  sub,
  state,
}: {
  event: TitanEvent
  sub: Subscription
  state: TitanState
}): boolean {
  return event.cardId === TITAN_CARD
    || threadAction({
      event,
      state,
    })
    || event.type.startsWith('titan.')
    || TITAN_THREAD_EVENTS.includes(event.type)
    || state.cards[event.cardId]?.title !== sub.titles?.[event.cardId]
}

const TITAN_THREAD_EVENTS: readonly EventType[] = [
  'session.compaction',
  'othrys.upgrade',
]

const readReplaced = () => new TitanError({
  code: 'THREAD_SUPERSEDED',
  message: 'A newer conversation read replaced this one',
})

const savedOnAnOlderPage = ({
  reply,
  page,
}: {
  reply: ThreadPage['entries'][number]
  page: ThreadPage
}) => {
  if (page.older === undefined || reply.at === undefined) {
    return false
  }

  const pageStart = page.entries.find(({ at }) => at !== undefined)?.at

  return pageStart !== undefined && reply.at < pageStart
}

export function createThreadSubscriptions({
  titanId,
  state,
  closed,
  send,
  agents,
}: {
  titanId: string
  state(): TitanState
  closed(): boolean
  send({
    ws,
    message,
  }: {
    ws: TitanClient
    message: ServerMessage
  }): boolean
  agents(): Pick<ReturnType<typeof createHost>, 'thread'>
}) {
  const epoch = nativeHome().epoch
  const maps = new Map<string, Map<TitanClient, Subscription>>()

  const threadSubscriptions = () => {
    for (const [
      card,
      map,
    ] of maps) {
      if (!map.size) {
        maps.delete(card)
      }
    }

    return [...maps.values()]
  }

  const subscriptionMap = ({ card }: { card: string }) => {
    let map = maps.get(card)

    if (!map) {
      map = new Map<TitanClient, Subscription>()
      maps.set(
        card,
        map,
      )
    }

    return map
  }

  const threadTimers = new Map<TitanClient, ReturnType<typeof setTimeout>>()
  const liveThreadTimers = new Map<Subscription, ReturnType<typeof setTimeout>>()
  const liveSentAt = new WeakMap<Subscription, number>()
  const retiredClients = new WeakSet<TitanClient>()
  const retireThreadClient = ({ws}: {ws: TitanClient}) => retiredClients.add(ws)

  const deliver = ({
    ws,
    sub,
    prepared,
    receipt,
  }: {
    ws: TitanClient
    sub: Subscription
    prepared: PreparedThread
    receipt?: string
  }) => {
    if (closed() || retiredClients.has(ws) || ws.readyState !== ws.OPEN) {
      return
    }

    if (subscriptionMap({card: sub.card}).get(ws) !== sub) {
      if (receipt !== undefined) {
        send({
          ws,
          message: {
            type: 'error',
            id: receipt,
            code: 'THREAD_CANCELLED',
            error: 'Conversation read cancelled because its subscription changed',
          },
        })
      }

      return
    }

    let message: ServerMessage = {
      type: 'thread',
      thread: prepared.thread,
    }

    if (receipt !== undefined) {
      message = prepared.delta ? {
        type: 'receipt',
        id: receipt,
        delta: prepared.delta,
      } : {
        type: 'receipt',
        id: receipt,
        thread: prepared.thread,
      }
    } else if (prepared.delta) {
      message = {
        type: 'thread.delta',
        delta: prepared.delta,
      }
    }

    const accepted = send({
      ws,
      message,
    })

    if (accepted && prepared.signature !== undefined) {
      sub.sent = prepared.signature
      sub.versioned = prepared.thread

      if (sub.view && prepared.thread.version !== undefined) {
        sub.view.version = prepared.thread.version
      }
    }
  }

  const liveThread = ({
    sub,
    card,
    page,
  }: {
    sub: Subscription
    card: Card
    page: ThreadPage
  }): ThreadPage => {
    const live = agents().thread({
      card,
      page,
    })

    if (card.id !== TITAN_CARD) {
      return {
        ...live,
        entries: taskReplyRemovals({
          card,
          entries: live.entries.filter(entry =>
            entry.streaming === undefined || !savedOnAnOlderPage({
              reply: entry,
              page,
            })),
        }),
      }
    }

    if (!page.logged || !live.entries.some(entry => entry.streaming === false)) {
      return live
    }

    let oldest: string | undefined

    for (const entry of page.entries) {
      if (entry.kind === 'message' && entry.streaming === undefined && entry.at
        && (oldest === undefined || entry.at < oldest)) {
        oldest = entry.at
      }
    }

    if (oldest === undefined) {
      return live
    }

    const beginning = oldest
    const shown = new Set((sub.versioned?.entries ?? [])
      .filter(entry => entry.streaming !== undefined)
      .map(entry => entry.messageId ?? entry.id))

    return {
      ...live,
      entries: live.entries.filter(entry => {
        const outside = entry.streaming === false && entry.at !== undefined && entry.at < beginning

        return !outside || shown.has(entry.messageId ?? entry.id)
      }),
    }
  }

  const prepareThread = ({
    sub,
    page,
    older = false,
    exactRange = false,
    push = false,
    card,
  }: {
    sub: Subscription
    card: Card
    page: ThreadPage
    older?: boolean
    exactRange?: boolean
    // A push the tab did not ask for is skipped when the page has not changed.
    push?: boolean
  }): PreparedThread | undefined => {
    sub.history = mergeThreadPages({
      before: exactRange ? null : sub.history ?? null,
      latest: page,
      olderPage: older,
    })
    let visible = sub.history
    const answersHeldPage = older || exactRange

    if (older) {
      visible = liveThread({
        sub,
        card,
        page: {
          ...sub.history,
          entries: sub.history.entries.filter(entry => entry.streaming === undefined),
          currentTurn: undefined,
        },
      })
    }

    if (page.card !== TITAN_CARD) {
      return versionThread({
        sub,
        prepared: visible,
        push,
        answersHeldPage,
      })
    }

    const current = state()
    const {
      tools,
      thinking,
    } = traces({
      view: effectiveView({ state: current }),
      card: TITAN_CARD,
    })
    const prepared = titanThreadView({
      state: current,
      page: visible,
      tools,
      thinking,
    })
    sub.thinking = thinking

    return versionThread({
      sub,
      prepared,
      push,
      answersHeldPage,
    })
  }

  const logFinishedChat = async ({
    sub,
    conversation,
    transcript,
  }: {
    sub: Subscription
    conversation: ThreadPage['entries']
    transcript: ThreadPage['entries']
  }) => {
    const logged = sub.loggedChatIds ?? new Set<string>()
    sub.loggedChatIds = logged
    const chatCapture = {
      conversation,
      transcript,
      state: state(),
    }
    const entries = shownChat(chatCapture).filter(entry => !logged.has(entry.id))

    if (!entries.length) {
      return
    }

    await appendChat({
      dir: chatDir({ titanId }),
      entries,
    })

    for (const entry of entries) {
      logged.add(entry.id)
    }
  }

  const versionThread = ({
    sub,
    prepared,
    push = false,
    answersHeldPage = false,
  }: {
    sub: Subscription
    prepared: ThreadPage
    push?: boolean
    answersHeldPage?: boolean
  }): PreparedThread | undefined => {
    const current = state()

    const transcript = prepared.entries
    const referenceEntries = [
      ...prepared.entries,
      ...prepared.conversation?.entries ?? [],
      ...Object.values(prepared.conversation?.folds ?? {}).flatMap(fold => fold.notes),
      ...Object.values(prepared.conversation?.trailing ?? {}).flat(),
    ]
    const referenced = joinMessageParts({ entries: referenceEntries })
      .flatMap(entry => noteIds({ text: entry.text }))
    prepared = wireThread({
      page: prepared,
      ...traces({
        view: effectiveView({ state: current }),
        card: prepared.card,
      }),
    })
    prepared = {
      ...prepared,
      notes: Object.fromEntries(savedNotes({
        titanId,
        card: prepared.card,
        state: current,
        ids: referenced,
      }).map(note => [
        note.id,
        note,
      ])),
    }

    if (prepared.card === TITAN_CARD && !prepared.logged) {
      const conversation = prepared.conversation?.entries ?? []
      setImmediate(() => background({
        name: 'chat log',
        run: () => logFinishedChat({
          sub,
          conversation,
          transcript,
        }),
        context: { titanId },
      }))
    }

    const sent = JSON.stringify(prepared.conversation ? {
      ...prepared,
      conversation: {
        ...prepared.conversation,
        through: 0,
      },
    } : prepared)

    if (push && sent === sub.sent) {
      return undefined
    }

    if (prepared.card === TITAN_CARD) {
      sub.titles = Object.fromEntries(Object.values(current.cards).map(card => [
        card.id,
        card.title,
      ]))
    }

    if (!sub.view) {
      sub.view = {
        id: randomUUID(),
        version: 0,
      }
    }

    const thread: ThreadPage = {
      ...prepared,
      epoch,
      stream: sub.view.id,
      version: sub.view.version + 1,
    }

    if (thread.conversation) {
      thread.conversation = {
        ...thread.conversation,
        through: current.seq,
      }
    }

    const asDelta = (push || answersHeldPage) && sub.sent !== undefined
    const delta = asDelta ? threadDelta({
      before: sub.versioned,
      after: thread,
    }) : undefined

    return {
      signature: sent,
      thread,
      delta,
    }
  }

  const captureThread = async ({ sub }: { sub: Subscription }) => {
    try {
      await captureCurrentChat({
        titanId,
        state,
      })
    } catch (error) {
      if (error instanceof TitanError && error.code === 'THREAD_SUPERSEDED' && sub.client) {
        refreshThread({
          ws: sub.client,
          invalidate: false,
        })
      }

      throw error
    }
  }

  const reportFailedRefresh = ({
    ws,
    error,
  }: {
    ws: TitanClient
    error: unknown
  }) => {
    if (error instanceof TitanError && error.code === 'THREAD_SUPERSEDED') {
      return
    }

    send({
      ws,
      message: {
        type: 'error',
        id: null,
        code: 'THREAD_UNAVAILABLE',
        error: 'Conversation could not be refreshed',
      },
    })
  }

  const refreshWhenCaptured = async ({
    ws,
    capturing,
  }: {
    ws: TitanClient
    capturing: Promise<void>
  }) => {
    try {
      await capturing
    } catch (error) {
      reportFailedRefresh({
        ws,
        error,
      })

      return
    }

    refreshThread({
      ws,
      invalidate: false,
    })
  }

  const currentThread = async ({
    sub,
    card,
    captureWaitMs,
  }: {
    sub: Subscription
    card: Card
    captureWaitMs?: number
  }) => {
    if (card.id === TITAN_CARD) {
      const capturing = captureThread({ sub })

      if (captureWaitMs === undefined) {
        await capturing
      } else {
        const captured = Symbol('captured')
        const finished = await Promise.race([
          capturing.then(() => captured),
          new Promise(resolve => setTimeout(
            resolve,
            captureWaitMs,
          )),
        ])
        const ws = sub.client

        if (finished !== captured && ws) {
          background({
            name: 'conversation refresh after capture',
            run: () => refreshWhenCaptured({
              ws,
              capturing,
            }),
            context: { titanId },
          })
        }
      }
    }

    const path = threadPath({ card })
    let native = 'unavailable'

    if (path) {
      try {
        const stat = statSync(path)
        native = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
      } catch { /* The missing transcript uses the saved event history. */ }
    }

    const chatStat = card.id === TITAN_CARD ? statSync(
      chatLogPath({ dir: chatDir({ titanId }) }),
      { throwIfNoEntry: false },
    ) : undefined
    const signature = JSON.stringify({
      chat: chatStat && `${chatStat.ino}:${chatStat.size}:${chatStat.mtimeMs}:${chatStat.ctimeMs}`,
      native,
      path,
      agent: card.agent,
    })

    if (!sub.base || sub.base.signature !== signature) {
      const selected = traces({
        view: effectiveView({ state: state() }),
        card: card.id,
      })
      let thinkingFrom: string | null | undefined

      if (selected.thinking && !sub.thinking && sub.history
        && sub.history.session === cardSessionId({ card })) {
        if (sub.history.older === undefined) {
          thinkingFrom = null
        } else {
          thinkingFrom = sub.history.entries[0]?.at
        }
      }

      const page = readThread({
        titanId,
        allTraces: card.id !== TITAN_CARD,
        thinkingFrom,
        state: state(),
        card,
      })

      sub.history = joinLatest({
        history: sub.history,
        latest: page,
        read: ({ before }) => readThread({
          titanId,
          allTraces: card.id !== TITAN_CARD,
          state: state(),
          card,
          before,
        }),
      })

      if (card.id === TITAN_CARD) {
        sub.base = {
          signature,
          page,
          project: createTitanThreadView({
            state: state(),
            page: sub.history,
            ...selected,
          }),
        }
        sub.thinking = selected.thinking
      } else {
        sub.base = {
          signature,
          page: sub.history,
        }
      }
    }

    const page = liveThread({
      sub,
      card,
      page: sub.base.page,
    })

    return sub.base.project ? sub.base.project({ page }) : page
  }

  const refreshThread = ({
    ws,
    invalidate = true,
    resync = false,
  }: {
    ws: TitanClient
    invalidate?: boolean
    resync?: boolean
  }) => {
    if (invalidate || resync) {
      for (const map of threadSubscriptions()) {
        const sub = map.get(ws)

        if (sub) {
          sub.base = undefined

          if (resync) {
            sub.sent = undefined
            sub.versioned = undefined
          }
        }
      }
    }

    if (closed() || threadTimers.has(ws)) {
      return
    }

    threadTimers.set(
      ws,
      setTimeout(
        () => background({
          name: 'conversation refresh',
          run: () => {
            threadTimers.delete(ws)

            return refreshThreadNow({ ws })
          },
        }),
        LATEST_DELAY_MS,
      ),
    )
  }

  const refreshThreadNow = async ({
    ws,
    only,
  }: {
    ws: TitanClient
    only?: Subscription
  }) => {
    if (ws.readyState !== ws.OPEN) {
      return
    }

    for (const map of threadSubscriptions()) {
      const sub = map.get(ws), card = sub && state().cards[sub.card]

      if (!card || (only && sub !== only)) {
        continue
      }

      if (sub.restoring) {
        sub.refreshPending = true
        continue
      }

      try {
        const building = performance.now()
        const base = sub.base
        const page = await currentThread({
          sub,
          card,
          captureWaitMs: CAPTURE_WAIT_MS,
        })
        const prepared = versionThread({
          sub,
          prepared: page,
          push: true,
        })

        if (prepared) {
          deliver({
            ws,
            sub,
            prepared,
          })
          // A page that kept its base only added live text: one line each while detailed logging is on.
          const live = sub.base !== undefined && sub.base === base
          // A rebuilt Titan page's size comes from its signature, the page apart from its version fields;
          // a live update's is on its detailed socket.send line, so it is not measured twice.
          const signature = live ? undefined : prepared.signature
          const ms = performance.now() - building

          if (live) {
            recordPush({ ms })
          }

          log({
            operation: live ? 'thread.live' : 'thread.page',
            detailed: live,
            titanId,
            taskId: card.id,
            count: prepared.thread.entries.length,
            bytes: signature === undefined ? undefined : Buffer.byteLength(signature),
            backlog: ws.bufferedAmount,
            ms,
          })
        }
      } catch (error) {
        reportFailedRefresh({
          ws,
          error,
        })
      }
    }
  }

  const refreshLiveThread = ({
    ws,
    card,
  }: {
    ws: TitanClient
    card: string
  }) => {
    const sub = subscriptionMap({ card }).get(ws)

    if (closed() || !sub || sub.card !== card || liveThreadTimers.has(sub)) {
      return
    }

    const last = liveSentAt.get(sub)
    const elapsed = last === undefined ? LIVE_TEXT_DELAY_MS : Date.now() - last

    const flush = () => {
      liveThreadTimers.delete(sub)
      liveSentAt.set(
        sub,
        Date.now(),
      )
      background({
        name: 'live conversation refresh',
        run: () => refreshThreadNow({
          ws,
          only: sub,
        }),
      })
    }

    if (elapsed >= LIVE_TEXT_DELAY_MS) {
      flush()

      return
    }

    liveThreadTimers.set(
      sub,
      setTimeout(
        flush,
        LIVE_TEXT_DELAY_MS - elapsed,
      ),
    )
  }

  const finishRead = ({
    sub,
    prepared,
    receipt,
  }: {
    sub: Subscription
    prepared: PreparedThread
    receipt?: string
  }) => {
    if (sub.client && receipt !== undefined) {
      deliver({
        ws: sub.client,
        sub,
        prepared,
        receipt,
      })
    }

    return prepared.thread
  }

  const threadPage = async ({
    sub,
    card,
    before,
    retain,
    receipt,
  }: {
    sub: Subscription
    card: Card
    before?: string
    retain?: ThreadBoundary
    receipt?: string
  }): Promise<ThreadPage> => {
    const leavesGap = before && sub.history && sub.history.older !== before

    if (leavesGap) {
      throw readReplaced()
    }

    sub.base = undefined

    if (before || retain) {
      sub.readVersion = (sub.readVersion ?? 0) + 1
    }

    const version = sub.readVersion

    if (before) {
      await currentThread({
        sub,
        card,
      })
    }

    if (before === undefined && !retain) {
      const prepared = versionThread({
        sub,
        prepared: await currentThread({
          sub,
          card,
        }),
      })!

      return finishRead({
        sub,
        prepared,
        receipt,
      })
    }

    const readPage = async ({ before }: { before?: string }): Promise<ThreadPage> => {
      const page = readThread({
        titanId,
        allTraces: card.id !== TITAN_CARD,
        state: state(),
        card,
        before,
      })

      return before ? page : liveThread({
        sub,
        card,
        page,
      })
    }

    if (retain) {
      sub.restoring = (sub.restoring ?? 0) + 1
    }

    try {
      if (retain && card.id === TITAN_CARD) {
        await captureThread({ sub })
      }

      let page = await readPage({ before })

      if (retain && !before) {
        page = await retainThreadPages({
          page,
          retain,
          read: readPage,
        })
      }

      if ((before || retain) && version !== sub.readVersion) {
        throw readReplaced()
      }

      sub.base = undefined
      const prepared = prepareThread({
        sub,
        card,
        page,
        older: before !== undefined,
        exactRange: retain !== undefined,
      })!

      return finishRead({
        sub,
        prepared,
        receipt,
      })
    } finally {
      if (retain) {
        sub.restoring = (sub.restoring ?? 1) - 1

        if (!sub.restoring && sub.refreshPending && sub.client) {
          sub.refreshPending = false
          refreshThread({ ws: sub.client })
        }
      }
    }
  }

  const threadEntries = async ({
    sub,
    card,
    ids,
  }: {
    sub: Subscription
    card: Card
    ids: string[]
  }): Promise<Record<string, string>> => {
    const current = await currentThread({
      sub,
      card,
    })
    const wanted = new Set(ids)
    const partsByMessage = new Map<string, Map<string, ThreadPage['entries'][number]>>()

    for (const entry of [
      ...sub.history?.entries ?? [],
      ...current.entries,
    ]) {
      const message = entry.messageId ?? entry.id

      if (entry.kind !== 'tool' || !wanted.has(message)) {
        continue
      }

      const parts = partsByMessage.get(message) ?? new Map()
      parts.set(
        entry.id,
        entry,
      )
      partsByMessage.set(
        message,
        parts,
      )
    }

    if (ids.some(id => !partsByMessage.has(id))) {
      throw new TitanError({
        code: 'THREAD_UNAVAILABLE',
        message: 'Tool details are no longer available in this conversation',
      })
    }

    return Object.fromEntries([...partsByMessage].map(([
      id,
      parts,
    ]) => {
      const ordered = [...parts.values()].sort((
        first,
        second,
      ) => (first.part ?? 0) - (second.part ?? 0))

      return [
        id,
        ordered.map(entry => readLogTool({
          titanId,
          entry,
        })).join(''),
      ]
    }))
  }

  const bindThread = ({
    ws,
    card,
  }: {
    ws: TitanClient
    card: Card
  }) => {
    const map = subscriptionMap({ card: card.id })
    const previous = map.get(ws)

    if (previous) {
      previous.watcher?.close()
      clearTimeout(liveThreadTimers.get(previous))
      liveThreadTimers.delete(previous)
    }

    const path = threadPath({ card })
    const sub: Subscription = {
      card: card.id,
      client: ws,
      path,
    }

    if (path) {
      let file: PathWatch | undefined

      const followFile = () => {
        file?.close()
        file = undefined

        try {
          file = watchPath({
            path,
            changed: () => refreshThread({
              ws,
              invalidate: false,
            }),
          })
        } catch { /* The folder watcher retries when the transcript appears. */ }
      }

      try {
        const folder = watchPath({
          path: dirname(path),
          changed: ({ filename }) => {
            if (!filename || String(filename) === basename(path)) {
              followFile()
              refreshThread({
                ws,
                invalidate: false,
              })
            }
          },
        })
        sub.watcher = {
          close: () => {
            folder.close()
            file?.close()
          },
        }
        followFile()
      } catch { /* Missing transcript remains explicit. */ }
    }

    map.set(
      ws,
      sub,
    )
  }

  const retainThreads = ({
    ws,
    cards,
  }: {
    ws: TitanClient
    cards: string[]
  }) => {
    for (const map of threadSubscriptions()) {
      const sub = map.get(ws)

      if (!sub || sub.card === TITAN_CARD || cards.includes(sub.card)) {
        continue
      }

      sub.watcher?.close()
      clearTimeout(liveThreadTimers.get(sub))
      liveThreadTimers.delete(sub)
      map.delete(ws)
    }
  }

  return {
    threadSubscriptions,
    retainThreads,
    subscriptionMap,
    threadTimers,
    liveThreadTimers,
    retireThreadClient,
    refreshLiveThread,
    refreshThread,
    threadPage,
    threadEntries,
    bindThread,
  }
}
