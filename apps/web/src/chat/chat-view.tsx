import { Button, InlineButton } from '#web-shared/ui/controls.tsx'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { ChatScroll } from './chat-scroll.ts'

const SCREEN_AND_A_HALF_ABOVE = '150% 0px 0px 0px'

export const CHAT_FRAME = 'chat-frame bg-(--chat-ground) [&>:is(.composer,.compaction-queue)]:mx-(--chat-inset) [&>.composer]:mb-(--chat-bottom-inset) [&_.composer-bar]:h-auto'

export interface OlderRows {
  cursor?: string
  load({ cursor }: { cursor: string }): Promise<void>
}

function OlderSentinel({
  scroll,
  older,
  loadingEarlier,
}: {
  scroll: ChatScroll
  older?: OlderRows
  loadingEarlier: boolean
}) {
  const marker = useRef<HTMLDivElement>(null)
  const [
    loading,
    setLoading,
  ] = useState(false)
  const [
    failure,
    setFailure,
  ] = useState<{
    cursor: string
    text: string
  }>()
  const latestOlder = useRef(older)
  const explicitRead = useRef(loadingEarlier)
  useLayoutEffect(() => {
    latestOlder.current = older
    explicitRead.current = loadingEarlier
  })
  const cursor = older?.cursor
  const offline = !older

  useEffect(
    () => {
      const element = marker.current
      const root = scroll.scroller.current

      if (offline) {
        setFailure(undefined)
      }

      const idle = !cursor || loading || loadingEarlier || failure?.cursor === cursor

      if (!element || !root || idle) {
        return
      }

      const observer = new IntersectionObserver(
        async reached => {
          if (!reached.some(entry => entry.isIntersecting) || explicitRead.current) {
            return
          }

          observer.disconnect()
          setLoading(true)

          try {
            await latestOlder.current?.load({ cursor })
          } catch (error) {
            setFailure({
              cursor,
              text: (error as Error).message,
            })
          } finally {
            setLoading(false)
          }
        },
        {
          root,
          rootMargin: SCREEN_AND_A_HALF_ABOVE,
        },
      )
      observer.observe(element)

      return () => observer.disconnect()
    },
    [
      cursor,
      loading,
      loadingEarlier,
      offline,
      failure,
    ],
  )

  const failedHere = failure !== undefined && failure.cursor === cursor

  return (
    <div ref={marker} className="chat-older min-h-7">
      {failedHere && (
        <p className="chat-older-failed flex h-full flex-wrap items-center justify-center gap-x-2 text-meta text-muted" role="alert">
          Earlier messages did not load: {failure.text}
          <InlineButton className="cursor-pointer text-gold" onClick={() => setFailure(undefined)}>Retry</InlineButton>
        </p>
      )}
      {(loading || loadingEarlier) && (
        <div className="chat-loading pointer-events-none flex h-full items-center justify-center" role="status" aria-label="Loading earlier messages">
          <span className="chat-spinner size-4 animate-titan-spin rounded-full border-2 border-line border-t-muted motion-reduce:animate-titan-spin-reduced" aria-hidden="true" />
        </div>
      )}
    </div>
  )
}

function ChatError({ text }: { text?: string }) {
  return (
    <p className="chat-error mt-4.5 flex max-w-full items-start gap-2 rounded-card border border-red/35 bg-red/8 px-3 py-2.5 text-ui wrap-anywhere text-red [&>svg]:mt-0.5" role="alert">
      <Icon name="error" size={ICON_SIZE.control} />
      {text}
    </p>
  )
}

function JumpToLatest({ scroll }: { scroll: ChatScroll }) {
  return (
    <>
      <div className="chat-fade pointer-events-none absolute inset-x-0 bottom-0 z-2 h-(--chat-end) animate-chat-fade bg-linear-to-b/srgb from-transparent to-(--chat-ground) motion-reduce:animate-none" aria-hidden="true" />
      <Button
        className="jump absolute bottom-2.5 left-jump-center z-3 size-jump animate-chat-fade justify-center rounded-full border border-line bg-surface p-0 text-ink shadow-jump enabled:hover:bg-raised motion-reduce:animate-none"
        aria-label="Jump to latest"
        title="Jump to latest"
        onClick={scroll.toEnd}
      >
        <Icon name="chevron_down" size={ICON_SIZE.toolbar} />
      </Button>
    </>
  )
}

export function Chat({
  title,
  scroll,
  older,
  loadingEarlier,
  error,
  status,
  children,
}: {
  title: string
  scroll: ChatScroll
  older?: OlderRows
  loadingEarlier: boolean
  error?: string
  status?: ReactNode
  children: ReactNode
}) {
  return (
    <div className="chat-body relative flex min-h-0 flex-1 flex-col">
      <div className="chat-viewport relative flex min-h-0 flex-1 flex-col">
        <div
          className="chat-messages thread relative block min-h-0 min-w-0 flex-1 scrollbar-gutter-both overflow-x-auto overflow-y-scroll px-(--chat-pad) pt-2.5 pb-(--chat-end) overflow-anchor-none focus-visible:-outline-offset-3"
          ref={scroll.scroller}
          role="region"
          aria-label={`${title} conversation`}
          data-away={scroll.reading || undefined}
          tabIndex={0}
          {...scroll.handlers}
        >
          <div className="chat-stream mx-auto max-w-(--chat-max) wrap-anywhere" ref={scroll.content}>
            <OlderSentinel
              scroll={scroll}
              older={older}
              loadingEarlier={loadingEarlier}
            />
            {children}
            {error && <ChatError text={error} />}
          </div>
        </div>
        {scroll.reading && <JumpToLatest scroll={scroll} />}
      </div>
      {status}
    </div>
  )
}
