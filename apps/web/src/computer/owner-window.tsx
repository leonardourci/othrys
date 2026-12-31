import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import type { OwnerInput } from '#computer/owner-input.ts'
import { useTouch } from '#web-shared/screen.ts'
import { Button, Input } from '#web-shared/ui/controls.tsx'
import { isEditing } from '#web-shared/ui/focus.ts'
import { Form } from '#web-shared/ui/form.tsx'

type Does = ({ input }: { input: OwnerInput }) => void

const SCROLL_PAUSE_MS = 250
const KEYS: Record<string, string> = {
  Enter: 'enter',
  Tab: 'tab',
  Escape: 'escape',
  Backspace: 'backspace',
  Delete: 'delete',
  Home: 'home',
  End: 'end',
  PageUp: 'pageup',
  PageDown: 'pagedown',
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
}

const shareOf = ({
  picture,
  clientX,
  clientY,
}: {
  picture: HTMLElement
  clientX: number
  clientY: number
}) => {
  const {
    left,
    top,
    width,
    height,
  } = picture.getBoundingClientRect()

  return {
    x: Math.min(
      1,
      Math.max(
        0,
        (clientX - left) / width,
      ),
    ),
    y: Math.min(
      1,
      Math.max(
        0,
        (clientY - top) / height,
      ),
    ),
  }
}

const modifiersOf = ({
  metaKey,
  ctrlKey,
  altKey,
  shiftKey,
}: KeyboardEvent) => [
  ...metaKey ? ['cmd' as const] : [],
  ...ctrlKey ? ['ctrl' as const] : [],
  ...altKey ? ['option' as const] : [],
  ...shiftKey ? ['shift' as const] : [],
]

// KEEP: A pasted text comes as a paste, so its shortcut stays with the browser.
const pastes = ({
  key,
  metaKey,
  ctrlKey,
}: KeyboardEvent) => (metaKey || ctrlKey) && key.toLowerCase() === 'v'

function inputOf({ event }: { event: KeyboardEvent }): OwnerInput | undefined {
  const named = KEYS[event.key]

  if (named) {
    return {
      key: named,
      modifiers: modifiersOf(event),
    }
  }

  if (event.key.length !== 1) {
    return undefined
  }

  return event.metaKey || event.ctrlKey ? {
    key: event.key.toLowerCase(),
    modifiers: modifiersOf(event),
  } : { text: event.key }
}

export function OwnerWindow({
  address,
  app,
  does,
  children,
}: {
  address?: string
  app: string
  does: Does
  children?: ReactNode
}) {
  const hands = useRef<HTMLDivElement>(null)
  const picture = useRef<HTMLImageElement>(null)
  const scrolledAt = useRef(0)
  useEffect(
    () => {
      // KEEP: Never out of a text they are writing, as when they took the window over on another screen.
      if (!isEditing({ target: document.activeElement ?? document.body })) {
        hands.current?.focus({ preventScroll: true })
      }
    },
    [],
  )

  const press = ({
    event: {
      clientX,
      clientY,
      detail: pressesInARow,
    },
  }: {
    event: MouseEvent
  }) => does({
    input: {
      press: {
        ...shareOf({
          picture: picture.current!,
          clientX,
          clientY,
        }),
        count: pressesInARow === 2 ? 2 : 1,
      },
    },
  })

  const type = ({ event }: { event: KeyboardEvent }) => {
    if (pastes(event) || event.nativeEvent.isComposing) {
      return
    }

    const input = inputOf({ event })

    if (input) {
      event.preventDefault()
      event.stopPropagation()
      does({ input })
    }
  }

  return (
    <div
      ref={hands}
      role="application"
      aria-label={`${app}, yours now`}
      tabIndex={0}
      className="flex min-h-0 flex-1 cursor-default items-center outline-none"
      onKeyDown={event => type({ event })}
      onPaste={event => {
        const text = event.clipboardData.getData('text/plain')

        if (text) {
          does({ input: { text } })
        }
      }}
    >
      {address ? (
        <img
          ref={picture}
          src={address}
          alt=""
          draggable={false}
          className="max-h-full max-w-full rounded-md outline-3 outline-offset-2 outline-gold-line"
          onClick={event => press({ event })}
          onWheel={event => {
            if (event.timeStamp - scrolledAt.current < SCROLL_PAUSE_MS || !event.deltaY) {
              return
            }

            scrolledAt.current = event.timeStamp
            does({
              input: {
                scroll: {
                  ...shareOf({
                    picture: picture.current!,
                    clientX: event.clientX,
                    clientY: event.clientY,
                  }),
                  direction: event.deltaY > 0 ? 'down' : 'up',
                },
              },
            })
          }}
        />
      ) : children}
    </div>
  )
}

export function TouchKeys({ does }: { does: Does }) {
  const touch = useTouch()
  const [
    text,
    setText,
  ] = useState('')

  if (!touch) {
    return null
  }

  return (
    <Form
      className="flex w-full items-center gap-2 px-3"
      submit={() => {
        if (text) {
          does({ input: { text } })
          setText('')
        } else {
          does({
            input: {
              key: 'enter',
              modifiers: [],
            },
          })
        }
      }}
    >
      <Input
        aria-label="Text for the window"
        placeholder="Type into the window"
        className="min-w-0 flex-1"
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        value={text}
        onChange={({ target }) => setText(target.value)}
      />
      <Button type="submit" variant="surface" className="min-h-11 px-3">{text ? 'Type it' : 'Enter'}</Button>
      <Button
        className="min-h-11 px-3"
        onClick={() => does({
          input: {
            key: 'backspace',
            modifiers: [],
          },
        })}
      >Delete
      </Button>
    </Form>
  )
}
