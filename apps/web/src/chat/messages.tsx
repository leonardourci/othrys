import type { SavedNote } from '#chat/note-reference.ts'
import { NoteReferencesProvider } from './note-references.tsx'
import { removableMessage } from './message-queue.ts'
import { MessageBubble, MessageFooter } from './message-surface.tsx'
import type { ChatDrafts } from './chat-drafts.ts'
import { ChatLine } from './chat-line.tsx'
import type { TurnActions } from '#chat/conversation.ts'
import type { Catalog } from '#chat/transcripts-catalog.ts'
import type { ThreadEntry } from '#chat/transcripts-read.ts'
import type { SavedLabelColor } from '#tasks/model.ts'
import { isEditing } from '#web-shared/ui/focus.ts'
import { kept } from '#web-shared/stable.ts'
import { InlineButton } from '#web-shared/ui/controls.tsx'
import { RichText } from '#web-shared/ui/rich-text.tsx'
import { CopyButton } from '#web-shared/ui/copy-button.tsx'
import { Tooltip } from '#web-shared/ui/tooltip.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { SavedTaskLabels,TaskReference,TaskReferencesProvider,type TaskReferenceData } from '#web-tasks/task-reference.tsx'
import { columnLook } from '#web-tasks/view.ts'
import {
  memo,useCallback,useContext,useEffect,useLayoutEffect,useMemo,useRef,useState,
  type ComponentProps,type RefObject,type ReactNode,
  type KeyboardEvent as KeyEvent,
} from 'react'
import { clock } from '#web-shared/time.ts'
import { ChatTokensContext } from './chat-token-text.tsx'
import { commentReplySummary,copiedText,orderedComments,type ChatComment,type SentPart } from './chat.ts'
import type { SentPlace } from '#chat/comment-message.ts'
import { ShowPlaceContext } from '#web-drawings/show-place.ts'
import { leadingTask, ownMessage, type TurnTiming } from '#chat/chat-messages.ts'
import { copyMessageChips } from './clipboard.ts'
import { CommentAnnotations } from './comment-annotations.tsx'
import { TouchSelectionLayer } from './touch-selection-layer.tsx'
import { clearSelections, setOwnRange, useOwnSelectionEnabled } from './touch-selection.ts'
import { SelectionToolbar } from './selection-toolbar.tsx'
import { useCommentDrafts } from './comment-drafts.ts'
import { focusChatComposer } from './composer-shortcut.ts'
import { HIGHLIGHT_SUPPORTED,clearHighlights,commentRanges,paintCommentRanges } from './comment-highlight.ts'
import { MessageComment } from './message-comment.tsx'
import {
  MESSAGE_CONTROLS,MESSAGE_DECORATIONS,isMessageBlockKey,messageBlock,messageBlockKey,samePassage,
  selectedPassage,type CommentPassage,
} from './message-selection.ts'
import type { OthrysLookup } from './othrys-action.ts'
import { MessageText } from './streaming.tsx'
import { progressRows } from './progress-rows.ts'
import { RefusalRow } from './refusal-row.tsx'
import { ProgressTrace, roleLabel } from './trace-row.tsx'
import { TurnActionsFold,TurnFooter } from './turn-actions.tsx'
import { applyRuntimeStyle } from '#web-shared/ui/runtime-style.ts'

const messageOf = ({ target }: { target: Element }) => target.closest('.message-row')
const SELECTION_ACTIONS_SELECTOR = '.comment-pill, .comment-dock'
let highlights = 0

function selectionBelongsToMessages({
  selection,
  messages,
}: {
  selection: Selection | null
  messages: HTMLElement | null
}) {
  return Boolean(selection && messages?.contains(selection.anchorNode)
    && messages.contains(selection.focusNode))
}

// A message the owner just sent shows at once, faded until the server records it.
export type ChatEntry = ThreadEntry & {
  sending?: boolean
  checking?: boolean
  // Why the owner's message was not sent; it stays with a retry.
  unsent?: string
  renderKey?: string
}

function useKeptEntries({ entries }: { entries: ChatEntry[] }) {
  const held = useRef<ChatEntry[]>([])
  const previous = new Map(held.current.map(entry => [
    entry.renderKey ?? entry.id,
    entry,
  ]))
  const next = entries.map(entry => kept({
    previous: previous.get(entry.renderKey ?? entry.id) ?? entry,
    next: entry,
  }))
  const unchanged = next.length === held.current.length && next.every((
    entry,
    index,
  ) => entry === held.current[index])

  if (!unchanged) {
    held.current = next
  }

  return held.current
}

function MessageTask({ entry }: { entry: ChatEntry }) {
  const task = leadingTask({ entry })

  return task ? (
    <span className="message-lead relative z-1 float-left mr-message-reference max-w-full font-chat text-chat leading-(--chat-line) [&_.draft-chip]:m-0 [&_.task-reference-space]:hidden [&:is(:has(+.markdown>:first-child:not(.message-block)),:has(+.markdown>.message-block:first-child>:first-child:not(p)))]:float-none [&:is(:has(+.markdown>:first-child:not(.message-block)),:has(+.markdown>.message-block:first-child>:first-child:not(p)))]:mb-(--block-gap) [&:is(:has(+.markdown>:first-child:not(.message-block)),:has(+.markdown>.message-block:first-child>:first-child:not(p)))]:block">
      <TaskReference id={task} />
    </span>
  ) : null
}

function ChatMessageText({
  catalog,
  colors,
  savedTaskLabels = false,
  ...props
}: ComponentProps<typeof MessageText> & {
  catalog?: Catalog | null
  colors?: SavedLabelColor[]
  savedTaskLabels?: boolean
}) {
  return (
    <ChatTokensContext.Provider
      value={{
        suggestions: catalog?.suggestions,
        colors,
      }}
    >
      <SavedTaskLabels.Provider value={savedTaskLabels}>
        <MessageText {...props} />
      </SavedTaskLabels.Provider>
    </ChatTokensContext.Provider>
  )
}

interface RowComment {
  comment: ChatComment
  number: number
}
interface MessageActions {
  removeMessage?({ entry }: { entry: ChatEntry }): void
  focus?({ id }: { id: string | null }): void
  remove({ id }: { id: string }): void
  release({ id }: { id: string }): void
  retry?({
    id,
    text,
    reference,
    replyId,
    targetAgent,
  }: ChatEntry): void

}
const NO_COMMENTS: RowComment[] = []

function SentPlaceButton({
  place,
  quote,
}: {
  place: SentPlace
  quote: string
}) {
  const show = useContext(ShowPlaceContext)

  return show ? (
    <InlineButton
      className="mb-1 block border-l-2 border-gold-line pl-2.5 text-left text-muted hover:text-ink"
      aria-label={`Show ${quote} in the drawing`}
      onClick={() => show({
        place,
        words: quote,
      })}
    >{quote}
    </InlineButton>
  ) : <RichText text={`> ${quote}`} />
}

function SentCommentReply({ parts }: { parts: SentPart[] }) {
  return (
    <div className="flex flex-col gap-5">
      {parts.map((
        {
          id,
          heading,
          place,
          quote,
          text,
        },
        index,
      ) => (
        <div key={id ?? index} data-sent-note={id}>
          {heading && <RichText text={heading} />}
          {place && quote && <SentPlaceButton place={place} quote={quote} />}
          <RichText text={text} />
        </div>
      ))}
    </div>
  )
}

const MessageRow = memo(function MessageRow({
  entry,
  fold,
  trailing,
  timing,
  inline,
  hasInline,
  hasTaskReferences,
  catalog,
  labelColors,
  assistantLabel,
  lookup,
  toolDetails,
  thinkingDetails,
  comments,
  active,
  drafts,
  actions,
  lookColumn,
  leadingTitle,
  timingTitle,
  openTask,
  canRetry,
  canRemove,
}: {
  entry: ChatEntry
  fold?: TurnActions
  trailing?: ThreadEntry[]
  timing?: TurnTiming
  inline?: ReactNode
  hasInline: boolean
  hasTaskReferences: boolean
  catalog?: Catalog | null
  labelColors?: SavedLabelColor[]
  assistantLabel: string
  lookup: OthrysLookup
  toolDetails: boolean
  thinkingDetails: boolean
  comments: RowComment[]
  active: string | null
  drafts: ChatDrafts
  actions: RefObject<MessageActions>
  lookColumn({ id }: { id: string }): ReturnType<typeof columnLook>
  leadingTitle?: string
  timingTitle?: string
  openTask?({ id }: { id: string }): void
  canRetry: boolean
  canRemove: boolean
}) {
  const retryMessage = canRetry && entry.unsent !== undefined && !entry.checking && !entry.sending
  const removeMessage = canRemove && removableMessage({ entry })
  const sentAt = entry.sent ?? entry.at
  const replyMessage = entry.kind === 'message' && !ownMessage({ entry }) && !entry.continued && !entry.refusals
  const namedAuthor = replyMessage && !entry.role.startsWith('assistant')
  const author = namedAuthor ? roleLabel({
    role: entry.role,
    assistantLabel,
  }) : undefined
  const refusal = entry.refusals
    ? <RefusalRow entry={entry} refusals={entry.refusals} /> : undefined
  const [toolRow] = entry.kind === 'tool' ? progressRows({ notes: [entry] }) : []
  const sentComments = ownMessage({ entry }) ? commentReplySummary({ text: entry.text }) : undefined

  if (toolRow && toolRow.kind !== 'message') {
    return (
      <MessageBubble
        data-entry-id={entry.id}
        kind="tool"
        aria-label={roleLabel({
          role: entry.role,
          assistantLabel,
        })}
      >
        <ProgressTrace row={toolRow} open={toolDetails} lookup={lookup} />
      </MessageBubble>
    )
  }

  return entry.kind === 'divider' ? (
    <ChatLine text={entry.text} at={entry.at} commit={entry.commit} />
  ) : (
    <>
      {fold?.notes.length ? (
        <TurnActionsFold
          agent={assistantLabel}
          fold={{
            tasks: [],
            notes: fold.notes,
          }}
          lookup={lookup}
          toolDetails={toolDetails}
          thinkingDetails={thinkingDetails}
        />
      ) : null}
      <MessageBubble
        data-entry-id={entry.id}
        kind={entry.kind}
        mine={ownMessage({ entry })}
        aria-label={roleLabel({
          role: entry.role,
          assistantLabel,
        })}
        data-streaming={entry.streaming || undefined}
        data-sending={entry.sending || undefined}
        data-unsent={entry.unsent !== undefined || undefined}
        data-othrys={entry.role === 'Othrys' || undefined}
        data-author={author}
      >
        {hasTaskReferences && !hasInline && (
          <MessageTask entry={entry} />
        )}
        {refusal ?? inline ?? (sentComments ? <SentCommentReply parts={sentComments.parts} /> : (
          <ChatMessageText
            catalog={ownMessage({ entry }) ? catalog : undefined}
            colors={labelColors}
            savedTaskLabels={entry.role === 'Othrys'}
            text={entry.text}
            streaming={entry.streaming}
            decorations={MESSAGE_DECORATIONS}
            openTask={openTask}
            columnLook={lookColumn}
            block={({
              index,
              offset: local,
              quote,
              children,
            }) => {
              const messageId = entry.messageId ?? entry.id
              const offset = (entry.part ?? 0) + local
              const key = messageBlockKey({
                messageId,
                offset,
              })
              const own = comments.filter(item => item.comment.offset === offset)

              return (
                <div
                  className="message-block relative min-w-0 rounded-preview"
                  data-message-block={key}
                  data-message-id={messageId}
                  data-message-at={entry.at}
                  data-message-reference={entry.reference}
                  data-block-index={index}
                  data-block-offset={offset}
                  data-quote={quote}
                  data-active={active === key}
                  role="group"
                  aria-label={`Message block ${index + 1}`}
                >
                  {children}
                  {own.map(({
                    comment,
                    number,
                  }) => (
                    <MessageComment
                      key={comment.id}
                      comment={comment}
                      drafts={drafts}
                      number={number}
                      inline
                      focus={() => actions.current.focus?.({ id: comment.id })}
                      remove={() => actions.current.remove({ id: comment.id })}
                      release={() => actions.current.release({ id: comment.id })}
                    />
                  ))}
                </div>
              )
            }}
          />
        ))}
      </MessageBubble>
      {ownMessage({ entry }) && !entry.continued && (
        <MessageFooter variant="owner">
          {entry.sender && <span className="break-all">via {entry.sender}</span>}
          {entry.checking && <span className="muted" role="status">Checking…</span>}
          {entry.unsent !== undefined && (
            <span className="unsent inline-flex items-center gap-1 px-1 py-0 text-red" role="alert">
              <Icon name="error" size={ICON_SIZE.inline} />Not sent · {entry.unsent}
            </span>
          )}
          <span className="inline-flex shrink-0 items-center gap-0.5">
            {retryMessage && (
              <InlineButton className="shrink-0 whitespace-nowrap" onClick={() => actions.current.retry?.(entry)}>
                Retry
              </InlineButton>
            )}
            {removeMessage && (
              <InlineButton
                className="shrink-0 px-1 whitespace-nowrap"
                aria-label="Remove message"
                onClick={() => actions.current.removeMessage?.({ entry })}
              >
                Remove
              </InlineButton>
            )}
            {sentAt && (
              <Tooltip
                asChild
                content={`Sent ${new Date(sentAt).toLocaleDateString()}, ${clock({
                  at: sentAt,
                  seconds: true,
                })}`}
              >
                <time dateTime={sentAt}>{clock({ at: sentAt })}</time>
              </Tooltip>
            )}
            <CopyButton
              label="Copy message"
              text={() => copiedText({
                text: entry.text,
                task: leadingTask({ entry }),
                title: leadingTitle,
              })}
            />
          </span>
        </MessageFooter>
      )}
      {trailing?.length ? (
        <TurnActionsFold
          agent={assistantLabel}
          fold={{
            tasks: [],
            notes: trailing,
          }}
          lookup={lookup}
          toolDetails={toolDetails}
          thinkingDetails={thinkingDetails}
        />
      ) : null}
      {fold?.tasks.length ? (
        <TurnActionsFold
          agent={assistantLabel}
          fold={{
            tasks: fold.tasks,
            notes: [],
          }}
          lookup={lookup}
        />
      ) : null}
      {replyMessage && (
        <TurnFooter entry={entry} turn={timing} taskTitle={timingTitle ?? leadingTitle} />
      )}
    </>
  )
})

export function Messages({
  entries: givenEntries,
  notes,
  lookup,
  comments,
  drafts,
  onCommentFocus,
  quote,
  toolDetails = true,
  thinkingDetails = true,
  taskReferences,
  openTask,
  assistantLabel,
  notify,
  folds,
  trailing,
  inline,
  timings,
  catalog,
  labelColors,
  retry,
  removeMessage,
}: {
  notes?: Record<string, SavedNote>
  removeMessage?({ entry }: { entry: ChatEntry }): void
  retry?({
    id,
    text,
    reference,
    replyId,
    targetAgent,
  }: ChatEntry): void
  catalog?: Catalog | null
  labelColors?: SavedLabelColor[]
  timings: Map<string, TurnTiming>
  folds?: Map<string, TurnActions>
  // Progress shown after an entry: the rest of its turn so far, or a turn that ended without a reply.
  trailing?: Map<string, ThreadEntry[]>
  inline?: Map<string, React.ReactNode>
  notify({ text }: { text: string }): void
  openTask?({ id }: { id: string }): void
  taskReferences?: Record<string, TaskReferenceData>
  toolDetails?: boolean
  thinkingDetails?: boolean
  assistantLabel: string
  entries: ChatEntry[]
  lookup: OthrysLookup
  comments: ChatComment[]
  drafts: ChatDrafts
  onCommentFocus?: MessageActions['focus']
  quote({ text }: { text: string }): void
}) {
  const showPlace = useContext(ShowPlaceContext)
  const entries = useKeptEntries({ entries: givenEntries })
  const root = useRef<HTMLDivElement>(null)
  const [
    active,
    setActive,
  ] = useState<string | null>(null)
  const [
    selection,
    setSelection,
  ] = useState<CommentPassage | null>(null)
  const [
    chatViewport,
    setChatViewport,
  ] = useState<Element | null>(null)
  useLayoutEffect(
    () => setChatViewport(root.current?.closest('.chat-viewport') ?? null),
    [],
  )
  const ordered = useMemo(
    () => orderedComments({ comments }),
    [comments],
  )
  const previousCommentRows = useRef(new Map<string, RowComment[]>())
  const rowComments = useMemo(
    () => {
      const grouped = new Map<string, RowComment[]>()
      ordered.forEach((
        comment,
        index,
      ) => {
        const items = grouped.get(comment.messageId) ?? []
        items.push({
          comment,
          number: index + 1,
        })
        grouped.set(
          comment.messageId,
          items,
        )
      })

      for (const [
        message,
        items,
      ] of grouped) {
        const before = previousCommentRows.current.get(message)

        if (before && before.length === items.length && items.every((
          item,
          index,
        ) =>
          item.comment === before[index]?.comment && item.number === before[index]?.number)) {
          grouped.set(
            message,
            before,
          )
        }
      }

      previousCommentRows.current = grouped

      return grouped
    },
    [ordered],
  )
  const lookColumn = columnLook
  const currentOpen = useRef(openTask)
  currentOpen.current = openTask
  const open = useCallback(
    ({ id }: { id: string }) => currentOpen.current?.({ id }),
    [],
  )

  const {
    addComment,
    pasteAsComment,
    remove,
    release,
  } = useCommentDrafts({
    root,
    drafts,
    notify,
    clearSelection: () => setSelection(null),
  })

  const removeAndKeepFocus = ({ id }: { id: string }) => {
    remove({ id })
    root.current?.focus({ preventScroll: true })
  }

  const handlers: MessageActions = {
    remove: removeAndKeepFocus,
    focus: onCommentFocus,
    release: ({ id }) => {
      onCommentFocus?.({ id: null })
      release({ id })
    },
    retry,
    removeMessage,
  }
  const actions = useRef(handlers)
  actions.current = handlers

  useEffect(() => {
    if (!selection) {
      return
    }

    const selectionShortcut = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null
      const selected = window.getSelection()
      const action = target?.closest(SELECTION_ACTIONS_SELECTOR)
      const actionInThisChat = action && action.closest('.chat-viewport') === chatViewport
      const selectionInThisChat = selectionBelongsToMessages({
        selection: selected,
        messages: root.current,
      })

      if (event.key === 'Escape' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey
        && !event.defaultPrevented && !event.isComposing
        && target !== root.current && !actionInThisChat) {
        setSelection(null)

        if (selected && !selected.isCollapsed && selectionInThisChat) {
          selected.removeAllRanges()
        }

        setOwnRange({ range: null })

        return
      }

      if (event.defaultPrevented || event.isComposing ||
        event.ctrlKey || event.metaKey || event.altKey ||
        event.key.length !== 1 || action ||
        target?.closest('.comment-top-line') || (target && isEditing({ target })) ||
        !selected?.toString().trim() || !selectionInThisChat) {
        return
      }

      event.preventDefault(); event.stopPropagation()
      addComment({
        quote: selection,
        text: event.key,
      })
    }

    window.addEventListener(
      'keydown',
      selectionShortcut,
      true,
    )

    return () => window.removeEventListener(
      'keydown',
      selectionShortcut,
      true,
    )
  })

  useEffect(
    () => {
      let retainCollapsedSelection = false

      const trackSelection = ({ mouseButtons }: { mouseButtons: number }) => {
        if (mouseButtons) {
          return
        }

        const browserSelection = window.getSelection()
        const focusNode = browserSelection?.focusNode ?? null
        const block = root.current?.contains(focusNode) ? messageBlock({ node: focusNode }) : null
        const next = selectedPassage({ messages: root.current })
        const focusedAction = document.activeElement?.closest(SELECTION_ACTIONS_SELECTOR)
        const actionInThisChat = focusedAction
          && focusedAction.closest('.chat-viewport') === root.current?.closest('.chat-viewport')
        const selectionCollapsed = browserSelection?.isCollapsed ?? true
        const keepPassage = selectionCollapsed && (retainCollapsedSelection || actionInThisChat)

        const blockKey = block?.dataset.messageBlock

        if (blockKey && !document.activeElement?.closest('.comment-card')) {
          setActive(blockKey)
        }

        setSelection(prior => {
          if (!next) {
            return keepPassage ? prior : null
          }

          return samePassage({
            before: prior,
            after: next,
          }) ? prior : next
        })
      }

      const rememberPointerType = (event: PointerEvent) => {
        retainCollapsedSelection = event.pointerType === 'touch' || event.pointerType === 'pen'
      }

      const dismissCollapsedSelection = (event: MouseEvent) => {
        const target = event.target instanceof Element ? event.target : null

        if (target?.closest(SELECTION_ACTIONS_SELECTOR)) {
          return
        }

        if (!selectedPassage({ messages: root.current })) {
          setSelection(null)
        }
      }

      let mouseButtons = 0

      const press = (event: MouseEvent) => {
        mouseButtons = event.buttons
      }

      const release = (event: MouseEvent) => {
        mouseButtons = event.buttons
        trackSelection({ mouseButtons })
      }

      const resetMouseButtonsOnBlur = () => {
        mouseButtons = 0
      }

      const change = () => trackSelection({ mouseButtons })
      document.addEventListener(
        'selectionchange',
        change,
      )
      document.addEventListener(
        'pointerdown',
        rememberPointerType,
        true,
      )
      document.addEventListener(
        'click',
        dismissCollapsedSelection,
        true,
      )
      document.addEventListener(
        'mousedown',
        press,
      ); document.addEventListener(
        'mouseup',
        release,
      )
      window.addEventListener(
        'blur',
        resetMouseButtonsOnBlur,
      )

      return () => {
        document.removeEventListener(
          'selectionchange',
          change,
        )
        document.removeEventListener(
          'pointerdown',
          rememberPointerType,
          true,
        )
        document.removeEventListener(
          'click',
          dismissCollapsedSelection,
          true,
        )
        document.removeEventListener(
          'mousedown',
          press,
        ); document.removeEventListener(
          'mouseup',
          release,
        )
        window.removeEventListener(
          'blur',
          resetMouseButtonsOnBlur,
        )
      }
    },
    [],
  )

  const quoteSelection = ({ passage }: { passage: CommentPassage }) => {
    quote({ text: passage.quote }); setSelection(null)
    clearSelections()
    requestAnimationFrame(() => focusChatComposer({ from: root.current }))
  }

  const pill = useRef<HTMLDivElement>(null)
  const ownSelection = useOwnSelectionEnabled()
  const [highlight] = useState(() => `othrys-comments-${++highlights}`)
  useLayoutEffect(
    () => {
      const host = root.current

      if (!HIGHLIGHT_SUPPORTED || !host) {
        return
      }

      const ranges = comments.flatMap(comment => commentRanges({
        host,
        comment,
      }))
      paintCommentRanges({
        name: highlight,
        ranges,
      })
    },
    [
      comments,
      entries,
      highlight,
    ],
  )
  useLayoutEffect(
    () => () => {
      clearHighlights({ name: highlight })
    },
    [highlight],
  )
  useLayoutEffect(
    () => {
      const placePillBesideLiveSelection = () => {
        const element = pill.current, host = root.current, selected = window.getSelection()

        if (!element || !host || !selected?.rangeCount || selected.isCollapsed
          || !host.contains(selected.getRangeAt(0).commonAncestorContainer)) {
          return
        }

        const range = selected.getRangeAt(0).getBoundingClientRect()
        const box = host.getBoundingClientRect(), half = element.offsetWidth / 2
        const center = range.left + range.width / 2 - box.left
        const pillCenter = Math.max(
          half,
          Math.min(
            center,
            box.width - half,
          ),
        )
        applyRuntimeStyle({
          element,
          values: {
            top: range.bottom - box.top,
            left: pillCenter - half,
          },
        })
      }

      placePillBesideLiveSelection()
      const observer = new ResizeObserver(placePillBesideLiveSelection)

      if (root.current) {
        observer.observe(root.current)
      }

      return () => observer.disconnect()
    },
    [
      selection,
      entries,
    ],
  )

  const commentSelected = () => {
    if (selection) {
      addComment({ quote: selection })
    }
  }

  const copySelected = ownSelection ? {
    afterCopied: () => {
      clearSelections()
      setSelection(null)
    },
  } : undefined

  const quoteSelected = () => {
    if (selection) {
      quoteSelection({ passage: selection })
    }
  }

  const selectionKey = ({ event }: { event: KeyEvent<HTMLDivElement> }) => {
    const {
      key,
      shiftKey,
      altKey,
      ctrlKey,
      metaKey,
    } = event

    const modified = altKey || ctrlKey || metaKey

    if (event.nativeEvent.isComposing || modified) {
      return
    }

    const fromMessages = event.target === event.currentTarget
    const target = event.target instanceof Element ? event.target : null
    const fromSelectionAction = target?.closest(SELECTION_ACTIONS_SELECTOR)

    if (key === 'Escape' && !shiftKey && (fromMessages || fromSelectionAction)) {
      event.preventDefault()
      setSelection(null)
      const selected = window.getSelection()

      if (selectionBelongsToMessages({
        selection: selected,
        messages: root.current,
      })) {
        selected?.removeAllRanges()
      }

      setOwnRange({ range: null })
      event.currentTarget.closest<HTMLElement>('.thread')?.focus({ preventScroll: true })

      return
    }

    if (!fromMessages || key !== 'Enter') {
      return
    }

    const selected = selectedPassage({ messages: root.current })

    if (selected) {
      event.preventDefault()

      if (shiftKey) {
        quoteSelection({ passage: selected })
      } else {
        addComment({ quote: selected })
      }
    }
  }

  return (
    <TaskReferencesProvider references={taskReferences} openTask={openTask}>
      <NoteReferencesProvider
        notes={notes}
        open={({ note }) => {
          const place = note.drawing

          return place && showPlace ? () => showPlace({
            place,
            words: note.quote,
          }) : undefined
        }}
      >
        <div
          className="messages relative flex flex-col gap-message-gap pt-2 outline-none in-[.chat-frame]:gap-(--chat-gap) [&_:is(a,img):not(.composer-field_*)]:user-drag-none"
          data-highlight={highlight}
          ref={root}
          role="document"
          aria-label="Messages"
          tabIndex={-1}
          onKeyDown={event => selectionKey({ event })}
          onCopy={event => {
            const editing = event.target instanceof Element && isEditing({ target: event.target })

            if (!editing && copyMessageChips({
              selection: window.getSelection(),
              clipboard: event.clipboardData,
            })) {
              event.preventDefault()
            }
          }}
          onDragStart={event => {
            const editing = event.target instanceof Element && isEditing({ target: event.target })

            if (!editing) {
              event.preventDefault()
            }
          }}
          onPaste={event => pasteAsComment({ event })}
        >
          {entries.map(entry => {
            const messageId = entry.messageId ?? entry.id
            const activeHere = isMessageBlockKey({
              key: active,
              messageId,
            }) ? active : null
            const task = leadingTask({ entry })
            const timedTask = timings.get(entry.id)?.task
            const rowKey = entry.renderKey ?? entry.id

            return (
              <div key={rowKey} className="message-row isolate flex flex-col gap-(--message-gap)">
                <MessageRow
                  entry={entry}
                  fold={folds?.get(entry.id)}
                  trailing={trailing?.get(entry.id)}
                  timing={timings.get(entry.id)}
                  inline={inline?.get(entry.id)}
                  hasInline={inline?.has(entry.id) ?? false}
                  hasTaskReferences={taskReferences !== undefined}
                  catalog={catalog}
                  labelColors={labelColors}
                  assistantLabel={assistantLabel}
                  lookup={lookup}
                  toolDetails={toolDetails}
                  thinkingDetails={thinkingDetails}
                  comments={rowComments.get(messageId) ?? NO_COMMENTS}
                  active={activeHere}
                  drafts={drafts}
                  actions={actions}
                  lookColumn={lookColumn}
                  leadingTitle={task ? taskReferences?.[task]?.title : undefined}
                  timingTitle={timedTask ? taskReferences?.[timedTask]?.title : undefined}
                  openTask={openTask ? open : undefined}
                  canRetry={retry !== undefined}
                  canRemove={removeMessage !== undefined}
                />
              </div>
            )
          })}
          <CommentAnnotations host={root} comments={ordered} highlight={highlight} />
          <SelectionToolbar
            root={root}
            pill={pill}
            viewport={chatViewport}
            selection={selection}
            comment={commentSelected}
            quote={quoteSelected}
            copy={copySelected}
            addComment={addComment}
            notify={notify}
          />
          {ownSelection && (
            <TouchSelectionLayer
              host={root}
              scope={messageOf}
              within="[data-message-block]"
              skip={`${MESSAGE_CONTROLS}, button`}
              keep={SELECTION_ACTIONS_SELECTOR}
            />
          )}
        </div>
      </NoteReferencesProvider>
    </TaskReferencesProvider>
  )
}
