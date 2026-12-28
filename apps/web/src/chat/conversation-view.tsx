import type { ComponentProps, ReactNode } from 'react'
import type { Command } from '#web-connection/connection.ts'
import { ChatCommandContext } from './chat-document.tsx'
import { ChatConnectedContext, ChatPlaceContext, type ChatPlace } from './home-route.ts'
import { Chat } from './chat-view.tsx'
import { Messages } from './messages.tsx'
import { TraceTexts, type ReadTraceTexts } from './trace-texts.ts'

export function ChatConversation({
  place,
  connected,
  command,
  readTraces,
  messages,
  notice,
  empty,
  children,
  ...chat
}: Omit<ComponentProps<typeof Chat>, 'children'> & {
  place: ChatPlace
  connected: boolean
  command: Command
  readTraces: ReadTraceTexts
  messages: ComponentProps<typeof Messages>
  notice?: ReactNode
  empty?: {
    text: string
    content?: ReactNode
  }
  children?: ReactNode
}) {
  const opening = empty && messages.entries.length === 0

  return (
    <ChatPlaceContext value={place}>
      <ChatConnectedContext value={connected}>
        <ChatCommandContext value={command}>
          <TraceTexts value={readTraces}>
            <Chat {...chat}>
              {notice}
              <Messages {...messages} />
              {children}
              {opening && (
                <>
                  <p className="mt-3 text-ui text-muted">{empty.text}</p>
                  {empty.content}
                </>
              )}
            </Chat>
          </TraceTexts>
        </ChatCommandContext>
      </ChatConnectedContext>
    </ChatPlaceContext>
  )
}
