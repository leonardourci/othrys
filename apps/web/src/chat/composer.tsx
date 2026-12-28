import { TITAN_CARD } from '#titan/identity.ts'
import { ComposerAction, ComposerBar, ComposerFrame } from './composer-ui.tsx'
import type { ChatDrafts } from './chat-drafts.ts'
import { commandBytes, MAX_MESSAGE_BYTES } from '#connection/server-protocol.ts'
import { readAttempt, saveAttempt } from './outbox.ts'
import { revealComment } from './comment-reveal.ts'
import { chatAround } from './composer-shortcut.ts'
import { useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react'
import type { ThreadPage } from '#chat/transcripts-read.ts'
import { sendableRequest } from './project-request.ts'
import { Button, NativeInput, ReadOnlyFields } from '#web-shared/ui/controls.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Popover } from '#web-shared/ui/popover.tsx'
import { ComposerField, type ComposerFieldHandle } from './composer-field.tsx'
import { commentReply, sendableComment, type ChatComment } from './chat.ts'
import type { Command } from '#web-connection/connection.ts'
import { composing } from '#web-shared/ime.ts'
import { CommentsDialog, CommentsPill } from './comments-dialog.tsx'
import { fileBlock } from '#chat/attachments.ts'
import { draftView, hasPendingImage } from './draft.ts'
import { useTouch } from '#web-shared/screen.ts'
import { ComposerExpand } from './composer-expand.tsx'
import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { ComposerShortcutHint } from './composer-shortcut-hint.tsx'
import { useFieldVoice } from './composer-voice.ts'
import { VoiceControl } from '#web-voice/voice-control.tsx'
import { showsRecorder } from '#web-voice/voice-input.ts'
import { replyArgs } from './chat-send.ts'
import { keySendWay, SEND_WAY, SendControl, useEnterWay } from './composer-queue.tsx'

const onReply = ({ comment }: { comment: ChatComment }) => !comment.drawing
  && sendableComment({ comment })

export function Composer({
  titanId,
  storageIdentity,
  card,
  title,
  drafts,
  thread,
  loadComment,
  command,
  notify,
  settings,
  meter,
  stop,
  stopLabel = 'Stop Titan',
  stopTitle = 'Stop Titan’s turn; workers keep going',
  compacting = false,
  projectRequest = false,
  projectRequested,
  fieldLabel,
  placeholder,
  sendLabel = 'Send reply',
  unavailable = false,
  limitHeight = true,
  showFocusShortcut = false,
  close,
  queue,
}: {
  fieldLabel?: string
  placeholder?: string
  sendLabel?: string
  unavailable?: boolean
  limitHeight?: boolean
  showFocusShortcut?: boolean
  close?(): void
  titanId: string
  storageIdentity: string
  card: string
  title: string
  drafts: ChatDrafts
  thread: ThreadPage | null
  loadComment({ comment }: { comment: ChatComment }): Promise<void>
  command: Command
  notify({ text }: { text: string }): void
  settings?: ReactNode
  meter?: ReactNode
  // Shown while Titan runs a turn: it stops that turn, never the workers.
  compacting?: boolean
  stop?(): Promise<void>
  stopLabel?: string
  stopTitle?: string
  // An Add project request to write into the draft; projectRequested clears it once written.
  projectRequest?: boolean
  projectRequested?(): void
  queue?: {
    list?: ReactNode
    unavailable?: string
  }
}) {
  const readOnly = useContext(ReadOnlyFields)
  const {
    setDraft,
    setComments,
  } = drafts
  const [
    sending,
    setSending,
  ] = useState(false)
  const [
    tall,
    setTall,
  ] = useState(false)
  const touch = useTouch()
  const enter = useEnterWay()
  const field = useRef<ComposerFieldHandle>(null)
  const form = useRef<HTMLFormElement>(null), files = useRef<HTMLInputElement>(null)
  const voice = useFieldVoice({
    field,
    scope: form,
    drafts,
    read: () => drafts.read().text,
    change: setDraft,
    fallback: card === TITAN_CARD,
    surface: 'message',
  })

  const recording = showsRecorder({ phase: voice.phase })

  const write = ({
    text,
    caret,
  }: {
    text: string
    caret: number
  }) => {
    // The field is mounted for the composer's whole life, so every write goes through it.
    field.current!.write({
      text,
      caret,
    })
  }

  useEffect(
    () => drafts.subscribe(() => {
      const text = drafts.read().text
      const editor = field.current

      if (editor && editor.read() !== text) {
        editor.write({
          text,
          caret: draftView({ text }).display.length,
        })
      }
    }),
    [drafts],
  )

  const cacheIdentity = storageIdentity
  const attempt = useRef(readAttempt({
    key: card,
    titanId: cacheIdentity,
  }))
  const commented = useSyncExternalStore(
    drafts.subscribe,
    () => drafts.read().comments.filter(comment => onReply({ comment })).length,
  )
  const disabled = useSyncExternalStore(
    drafts.subscribe,
    () => {
      const {
        text: draft,
        comments,
      } = drafts.read()
      const outgoing = commentReply({
        draft,
        comments,
        titanId,
        card,
      })

      return !outgoing.trim() || hasPendingImage({ text: outgoing })
    },
  )
  const [
    listing,
    setListing,
  ] = useState<string[] | null>(null)

  const closeListing = useCallback(
    () => setListing(null),
    [],
  )
  const showComment = useCallback(
    async ({ id }: { id: string }) => {
      setListing(null)
      const comment = drafts.read().comments.find(item => item.id === id)

      if (!comment) {
        return
      }

      try {
        await loadComment({ comment })
        requestAnimationFrame(() => {
          const host = chatAround({ from: form.current })?.querySelector<HTMLElement>('.messages')

          if (host && !revealComment({
            host,
            comment,
          })) {
            notify({ text: 'This comment’s message is unavailable' })
          }
        })
      } catch (error) {
        notify({ text: (error as Error).message })
      }
    },
    [
      drafts,
      loadComment,
      notify,
    ],
  )

  const insertBlock = ({ block }: { block: string }) => field.current!.insertBlock({ block })

  const canQueue = queue !== undefined && queue.unavailable === undefined

  const send = async ({
    restore = false,
    queued = false,
  }: {
    restore?: boolean
    queued?: boolean
  } = {}) => {
    const {
      text: draft,
      comments,
    } = drafts.read()
    const sendable = comments.filter(comment => sendableComment({ comment }))
    const outgoing = commentReply({
      draft,
      comments,
      titanId,
      card,
    })
    const request = sendableRequest({
      text: restore && attempt.current ? attempt.current.text : outgoing,
    })
    const text = request.text

    if (readOnly || unavailable || sending || !text.trim()) {
      return
    }

    if (request.unpicked) {
      notify({ text: 'Pick a project or folder to add first.' })
      field.current?.input?.focus()

      return
    }

    if (hasPendingImage({ text })) {
      notify({ text: 'Images are still loading. Send once they are in.' })

      return
    }

    if (attempt.current?.text !== text) {
      attempt.current = {
        text,
        id: crypto.randomUUID(),
        pending: true,
      }
    }

    attempt.current.pending = true

    if (!restore) {
      attempt.current.queue = queued
    }

    saveAttempt({
      key: card,
      titanId: cacheIdentity,
      attempt: attempt.current,
    })
    const taken = restore ? null : {
      draft,
      comments: sendable,
    }
    setSending(true)

    if (taken) {
      write({
        text: '',
        caret: 0,
      })
      setComments({ items: comments.filter(comment => !sendableComment({ comment })) })
      drafts.flush()
      field.current?.closePickers()
      setTall(false)
    }

    try {
      await command({
        name: 'reply',
        args: replyArgs({
          card,
          text,
          id: attempt.current.id,
          queue: attempt.current.queue,
        }),
      })
    } catch {
      // The chat keeps a message that was not sent, marked with a retry; the error is shown there.
    } finally {
      attempt.current = null
      saveAttempt({
        key: card,
        titanId: cacheIdentity,
        attempt: null,
      })
      setSending(false)
    }
  }

  useEffect(
    () => {
      const saved = readAttempt({
        key: card,
        titanId: cacheIdentity,
      })

      if (attempt.current?.pending && saved?.pending && saved.id === attempt.current.id) {
        void send({ restore: true })
      }
    },
    [],
  )

  const draftKey = ({ event: e }: { event: KeyboardEvent<HTMLDivElement> }) => {
    if (composing({ event: e.nativeEvent })) {
      return
    }

    if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !touch) {
      e.preventDefault()

      if (!e.repeat) {
        void send({
          queued: canQueue && keySendWay({
            event: e.nativeEvent,
            enter,
          }) === 'queue',
        })
      }
    }
  }

  const enterQueues = canQueue && enter === 'queue'
  const mainWay = enterQueues ? SEND_WAY.queue.name : 'Send'
  const sendHint = touch ? mainWay : `${mainWay} · Enter`
  const expanded = touch && tall && !close
  const cornerPadding = touch || close ? '[&_.composer-queue]:pr-7 [&_.composer-text]:pr-7' : ''
  const showShortcutHint = showFocusShortcut && !touch && !close
  const sendTitle = sending ? 'Sending…' : `${sendHint}${thread?.route ? ` · through ${thread.via ?? 'the recorded route'}` : ''}`
  const sendDisabled = readOnly || unavailable || sending || disabled

  return (
    <ComposerFrame
      ref={form}
      className={`data-tall:max-h-none! data-tall:[&_.composer-text]:max-h-composer-tall! data-tall:[&_.composer-text]:min-h-composer-tall ${cornerPadding}`}
      data-limit-height={limitHeight || undefined}
      data-tall={expanded || undefined}
      aria-busy={sending}
      // eslint-disable-next-line othrys/object-params -- React owns form event handlers.
      onSubmit={e => {
        e.preventDefault(); void send({ queued: enterQueues })
      }}
      // eslint-disable-next-line othrys/object-params -- React owns form event handlers.
      onDragOver={event => {
        if (event.dataTransfer.types.includes('Files')) {
          event.preventDefault()
        }
      }}
      // eslint-disable-next-line othrys/object-params -- React owns form event handlers.
      onDrop={event => {
        if (readOnly) {
          event.preventDefault(); event.stopPropagation()

          return
        }

        if (event.dataTransfer.files.length) {
          event.preventDefault(); field.current?.attach({ files: [...event.dataTransfer.files] })
        }
      }}
    >
      {queue?.list}
      {commented > 0 && (
        <CommentsPill
          count={commented}
          open={() => setListing(drafts.read().comments
            .filter(comment => onReply({ comment })).map(c => c.id))}
          remove={() => setComments({
            items: drafts.read().comments.filter(({ drawing }) => drawing),
          })}
        />
      )}
      {listing && (
        <CommentsDialog
          drafts={drafts}
          shown={listing}
          show={showComment}
          close={closeListing}
        />
      )}
      {close ? (
        <IconButton
          className="composer-tall absolute top-1 right-1 z-1"
          label="Close composer"
          icon="close"
          size="compact"
          onClick={close}
        />
      )
        : touch && <ComposerExpand tall={expanded} toggle={() => setTall(open => !open)} />}
      <ComposerField
        ref={field}
        standalone={false}
        limitHeight={limitHeight}
        id={`reply-${card}`}
        value={drafts.read().text}
        change={setDraft}
        label={fieldLabel ?? `Reply to ${title}`}
        placeholder={placeholder ?? (title === 'Titan' ? 'Message Titan…' : 'Reply, or / for commands…')}
        onKeyDown={draftKey}
        projectRequests
        projectRequest={projectRequest}
        projectRequested={projectRequested}
        corner={showShortcutHint && <ComposerShortcutHint drafts={drafts} />}
      />
      <ComposerBar>
        <Popover
          disabled={readOnly}
          label="Add to message"
          className="composer-add shrink-0 [&>.button]:size-(--spacing-composer-control) [&>.button]:min-h-(--spacing-composer-control) [&>.button]:justify-center [&>.button]:p-0 [&>.popover-panel]:w-max! [&>.popover-panel]:p-1.25! [&>.popover-panel>.button]:flex [&>.popover-panel>.button]:w-full [&>.popover-panel>.button]:justify-start [&>.popover-panel>.button]:gap-2 [&>.popover-panel>.button]:whitespace-nowrap"
          trigger={<Icon name="paperclip" size={ICON_SIZE.toolbar} />}
        >
          {({ close }) => (
            <>
              <Button
                onClick={() => {
                  close(); files.current?.click()
                }}
              >
                <Icon name="paperclip" size={ICON_SIZE.control} />Insert files or images
              </Button>
              <Button
                onClick={() => {
                  close(); field.current?.mention()
                }}
              >
                <Icon name="mention" size={ICON_SIZE.control} />Mention
              </Button>
            </>
          )}
        </Popover>
        <NativeInput
          ref={files}
          type="file"
          multiple
          hidden
          aria-label="Insert files or images"
          onChange={({ target }) => {
            const chosen = [...(target.files ?? [])]
            const images = chosen.filter(file => file.type.startsWith('image/'))
            const selected = chosen.filter(file => !images.includes(file))
            target.value = ''

            if (images.length) {
              field.current?.attach({ files: images })
            }

            if (!selected.length) {
              return
            }

            void (async () => {
              try {
                const contents = await Promise.all(selected.map(async file => {
                  if (file.size > MAX_MESSAGE_BYTES) {
                    throw new Error(`${file.name} exceeds the 64 KiB message limit.`)
                  }

                  const bytes = await file.arrayBuffer()
                  const text = new TextDecoder(
                    'utf-8',
                    { fatal: true },
                  ).decode(bytes)

                  if (text.includes('\0')) {
                    throw new Error(`${file.name} is not a UTF-8 text file.`)
                  }

                  return fileBlock({
                    name: file.name,
                    text,
                  })
                }))
                const before = drafts.read().text
                const next = insertBlock({ block: contents.join('\n\n') })
                const text = commentReply({
                  draft: next,
                  comments: drafts.read().comments,
                  titanId,
                  card,
                })
                const id = crypto.randomUUID()
                const name = 'reply'
                const args = [
                  card,
                  text,
                  id,
                ]

                if (commandBytes({
                  name,
                  args,
                }) > MAX_MESSAGE_BYTES) {
                  write({
                    text: before,
                    caret: draftView({ text: before }).display.length,
                  })
                  throw new Error('Files and draft exceed the 64 KiB message limit. Draft kept.')
                }
              } catch (error) {
                notify({ text: error instanceof Error ? error.message : 'Could not read the selected files.' })
              }
            })()
          }}
        />
        {!recording && settings}
        {!recording && meter}
        {stop && (
          <ComposerAction
            kind="stop"
            disabled={readOnly}
            aria-label={compacting ? 'Cancel compaction' : stopLabel}
            title={compacting ? 'Cancel compaction' : stopTitle}
            onClick={() => void stop()}
          >
            <Icon name="stop" size={ICON_SIZE.badge} />
          </ComposerAction>
        )}
        <VoiceControl voice={voice} label="Dictate reply" className="ml-auto [&~.composer-send]:ml-0" />
        {queue ? (
          <SendControl
            label={sendLabel}
            title={sendTitle}
            disabled={sendDisabled}
            unavailable={queue.unavailable}
            send={({ queue: queued }) => void send({ queued })}
          />
        ) : (
          <ComposerAction
            kind="send"
            type="submit"
            variant="primary"
            aria-label={sendLabel}
            title={sendTitle}
            disabled={sendDisabled}
          >
            <Icon name="send" size={ICON_SIZE.toolbar} />
          </ComposerAction>
        )}
      </ComposerBar>
    </ComposerFrame>
  )
}
