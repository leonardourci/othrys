import type { Meta } from '#core/command-meta.ts'
import { titanActor } from '#core/request-context.ts'
import { withWriter } from '#core/writer.ts'
import { titanEvent } from './titan.ts'
import { TITAN_CARD } from './identity.ts'
import { titanConfig } from './config.ts'

const NOTICE_LENGTH = 180
const PLAIN_LENGTH = 6000

export async function titanNotice({
  titanId,
  id,
  at,
  text,
  plain = false,
}: {
  titanId: string
  id: string
  at: string
  text: string
  // Keeps the text's lines, for a message that lists things.
  plain?: boolean
}): Promise<void> {
  await withWriter({
    titanId,
    fn: ({ writer }) => {
      const decision = titanEvent({
        state: writer.state,
        cardId: TITAN_CARD,
        meta: {
          id,
          at,
          actor: 'othrys',
        },
        change: {
          type: 'titan.message',
          data: {
            action: 'send',
            titan: titanConfig({
              state: writer.state,
              id: titanId,
            }).titan.id,
            text: plain ? text.slice(
              0,
              PLAIN_LENGTH,
            ) : text.replaceAll(
              /\s+/g,
              ' ',
            ).slice(
              0,
              NOTICE_LENGTH,
            ),
          },
        },
      })

      if ('event' in decision) {
        writer.append({ event: decision.event })
      }
    },
  })
}

export async function settingsNotice({
  titanId,
  meta,
  changeId,
  text,
}: {
  titanId: string
  meta: Meta
  changeId: string
  text: string
}): Promise<void> {
  if (!titanActor({ actor: meta.actor })) {
    return
  }

  await titanNotice({
    titanId,
    id: `settings:${changeId}`,
    at: meta.at,
    text,
  })
}
