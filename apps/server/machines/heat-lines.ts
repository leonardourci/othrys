import { applyDecision } from '#store/decision.ts'
import type { TitanState } from '#store/model.ts'
import { readableTitans } from '#store/home-migration.ts'
import { loadTitan } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import type { Card } from '#tasks/model.ts'
import { decideChatLine } from '#chat/chat-line.ts'
import { titanWorking } from '#messages/chat-queue.ts'
import { TITAN_CARD } from '#titan/identity.ts'
import type { TitanMessage } from '#titan/model.ts'
import { agentActivity } from '#workers/activity.ts'
import { heatLineText } from './heat-text.ts'
import { machineName, type Machine, type MachineReading } from './model.ts'

const HOUR_MS = 60 * 60_000
const HEAT_LINE_ID_PREFIX = 'machine-heat:'

const heatLinesAfter = ({
  state,
  task,
  time,
}: {
  state: TitanState
  task?: string
  time: number
}): TitanMessage[] => (state.titanMessages ?? []).filter(message => {
  const ofThisChat = message.id.startsWith(HEAT_LINE_ID_PREFIX) && message.task === task

  return ofThisChat && Date.parse(message.at) > time
})

export function unreadHeatLines({
  state,
  task,
}: {
  state: TitanState
  task: string
}): TitanMessage[] {
  const latest = heatLinesAfter({
    state,
    task,
    time: Date.now() - HOUR_MS,
  }).at(-1)

  return latest && !latest.received ? [latest] : []
}

function workingChats({ state }: { state: TitanState }): (string | undefined)[] {
  const isWorking = ({ card }: { card: Card }) => card.id !== TITAN_CARD && agentActivity({
    card,
    cards: state.cards,
    sessions: state.sessions,
    ownSessionOnly: true,
  }) === 'working'
  const workers = Object.values(state.cards).filter(card => isWorking({ card }))

  return workers.length || titanWorking({ state }) ? [
    undefined,
    ...workers.map(card => card.id),
  ] : []
}

export async function writeHeatLines({
  machine,
  reading,
  since,
}: {
  machine: Machine
  reading: MachineReading
  since: string
}): Promise<void> {
  const text = heatLineText({
    name: machineName({
      ...machine,
      reading,
    }),
    celsius: reading.heat.celsius,
  })

  for (const titanId of readableTitans()) {
    const { state } = loadTitan({ titanId })
    const chats = workingChats({ state }).filter(task => !heatLinesAfter({
      state,
      task,
      time: Date.parse(since) - HOUR_MS,
    }).length)

    if (!chats.length) {
      continue
    }

    await withWriter({
      titanId,
      fn: ({ writer }) => {
        for (const task of chats) {
          applyDecision({
            writer,
            decision: decideChatLine({
              state: writer.state,
              id: `${HEAT_LINE_ID_PREFIX}${since}${task === undefined ? '' : `:${task}`}`,
              text,
              task,
            }),
          })
        }
      },
    })
  }
}
