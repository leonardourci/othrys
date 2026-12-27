/* eslint-disable othrys/object-params -- Pi owns these extension API signatures. */
export const PI_CONTEXT_REQUEST = 'othrys-compacted-context'
export const PI_CONTEXT_EXTENSION = import.meta.url
const CONTEXT_TIMEOUT_MS = 50_000

interface ContextMessage {
  role: string
  customType?: string
  content?: unknown
  display?: boolean
  timestamp?: number
}

interface SessionEntry {
  type: string
  customType?: string
  content?: unknown
  timestamp?: string
  message?: ContextMessage
  data?: {
    text?: string
    contextAt?: number
  }
}

export interface PiContextHandlers {
  session_start(
    event: unknown,
    context: { sessionManager: { getBranch(): SessionEntry[] } }
  ): void
  context(event: { messages: ContextMessage[] }): { messages: ContextMessage[] } | undefined
  session_compact(
    event: unknown,
    context: {
      ui: {
        input(
          title: string,
          placeholder: string,
          options: { timeout: number }
        ): Promise<string | undefined>
      }
    }
  ): Promise<void>
}

interface ContextApi {
  appendEntry(
    customType: string,
    data: {
      text: string
      contextAt: number
    }
  ): void
  on<Event extends keyof PiContextHandlers>(
    event: Event,
    handler: PiContextHandlers[Event]
  ): void

}

function messageText({ content }: { content: unknown }): string {
  if (typeof content === 'string') {
    return content
  }

  if (!Array.isArray(content)) {
    return ''
  }

  return content.flatMap(block => block && typeof block === 'object'
    && 'text' in block && typeof block.text === 'string' ? [block.text] : []).join('\n')
}

export default function restoreContext(pi: ContextApi): void {
  let memory: {
    text: string
    at: number
  } | undefined

  pi.on(
    'session_start',
    (
      _event,
      context,
    ) => {
      memory = undefined
      const branch = context.sessionManager.getBranch()

      for (let index = branch.length - 1; index >= 0; index--) {
        const entry = branch[index]

        if (entry.type === 'custom' && entry.customType === 'othrys-context'
          && typeof entry.data?.text === 'string') {
          let at = entry.data.contextAt ?? Date.parse(entry.timestamp ?? '')

          if (!Number.isFinite(at)) {
            at = Date.now()
          }

          memory = {
            text: entry.data.text,
            at,
          }

          return
        }

        if (entry.type === 'message' && entry.message?.role === 'user'
        && /<othrys-(?:digest|memory)\b[^>]*\bfull="true"[^>]*>/.test(messageText({ content: entry.message.content }))) {
          return
        }
      }
    },
  )
  pi.on(
    'context',
    ({ messages }) => {
      const current = memory

      if (!current) {
        return undefined
      }

      const previous = messages.flatMap((
        message,
        index,
      ) =>
        message.role === 'custom' && message.customType === 'othrys-context' ? [index] : [])
      const remaining = messages.filter((
        _message,
        index,
      ) => !previous.includes(index))
      let position = remaining.findIndex(message => message.timestamp !== undefined
        && (message.timestamp > current.at
          || message.timestamp === current.at && message.role !== 'compactionSummary'))

      if (position === -1) {
        position = remaining.length
      }

      if (previous.length === 1 && previous[0] === position
        && messages[previous[0]].content === current.text) {
        return undefined
      }

      return {
        messages: [
          ...remaining.slice(
            0,
            position,
          ),
          {
            role: 'custom',
            customType: 'othrys-context',
            content: current.text,
            display: false,
            timestamp: current.at,
          },
          ...remaining.slice(position),
        ],
      }
    },
  )
  pi.on(
    'session_compact',
    async (
      _event,
      context,
    ) => {
      const text = await context.ui.input(
        PI_CONTEXT_REQUEST,
        '',
        { timeout: CONTEXT_TIMEOUT_MS },
      )

      if (!text) {
        return
      }

      memory = {
        text,
        at: Date.now(),
      }
      pi.appendEntry(
        'othrys-context',
        {
          text,
          contextAt: memory.at,
        },
      )
    },
  )
}
