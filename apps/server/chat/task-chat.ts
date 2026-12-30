import { join } from 'node:path'
import { prepareEvents, scanEvents } from '#store/event-log.ts'
import { log } from '#diagnostics/diagnostics.ts'
import { nativeHome } from '#store/native-home.ts'
import { nativeJson } from '#store/native-state.ts'
import { loadTitan } from '#store/store.ts'
import { taskFiles } from '#store/file-home.ts'
import { othrysHome } from '#store/paths.ts'
import { CHAT_KIND, type LogFact } from '#store/log.ts'
import { appendTimes, longCommands, removeTimes } from '#tasks/times-file.ts'
import { nativeSources, nativeWindow } from './native-window.ts'
import { CATCH_UP_OVERLAP_MS, eventEntries, inConversationOrder, transcriptChat } from './log-capture.ts'
import { taskInputs } from './task-inputs.ts'
import { alreadyInLog, ensureOutputs, flushOutputs, load, queueChatWrite, shapeEntry, type ChatInput, type PendingOutputs } from './log.ts'

const taskFolder = ({
  titanId,
  task,
}: {
  titanId: string
  task: string
}) => taskFiles({
  home: othrysHome(),
  titan: titanId,
  task,
})

function saveCommandTimes({
  titanId,
  task,
  dir,
  chat,
}: {
  titanId: string
  task: string
  dir: string
  chat: ChatInput[]
}): boolean {
  try {
    appendTimes({
      dir,
      lines: longCommands({ lines: chat }),
    })

    return true
  } catch (error) {
    log({
      level: 'warn',
      operation: 'times.append',
      titanId,
      taskId: task,
      error,
    })

    return false
  }
}

function appendTaskChat({
  titanId,
  task,
  entries,
  closed,
}: {
  titanId: string
  task: string
  entries: ChatInput[]
  closed(): boolean
}): Promise<number> {
  const dir = taskFolder({
    titanId,
    task,
  })
  const path = join(
    dir,
    'task.log',
  )

  return queueChatWrite({
    path,
    run: async () => {
      if (closed()) {
        return 0
      }

      const state = load({ path })
      const outputs = new Map<string, PendingOutputs>()
      const facts = new Map<string, LogFact>()
      const chat: ChatInput[] = []

      for (const entry of entries) {
        const inLog = alreadyInLog({
          state,
          entry,
        })

        if (inLog || facts.has(entry.id)) {
          continue
        }

        const line = shapeEntry({
          dir,
          entry,
          n: 0,
          outputs,
        })
        const fact: LogFact = {
          id: line.id,
          at: line.at,
          by: 'daemon',
          t: CHAT_KIND,
          kind: line.kind,
          sender: line.sender,
          text: line.text,
          summary: line.summary,
          src: line.src,
          full: line.full,
        }

        chat.push(line)
        facts.set(
          line.id,
          nativeJson({ value: fact }),
        )
      }

      if (!facts.size) {
        return 0
      }

      await ensureOutputs({ dir })
      await flushOutputs({ outputs })

      if (closed()) {
        return 0
      }

      // KEEP: times come first: a stop between the two writes repeats a command, which reading ignores, and never loses one.
      const timesSaved = saveCommandTimes({
        titanId,
        task,
        dir,
        chat,
      })

      await nativeHome().files.changeTask({
        titan: titanId,
        task,
        decide: () => [...facts.values()],
      })

      if (!timesSaved) {
        removeTimes({ dir })
      }

      for (const fact of facts.values()) {
        state.ids.add(fact.id)

        if (fact.at > (state.newestChatAt ?? '')) {
          state.newestChatAt = fact.at
        }
      }

      return facts.size
    },
  })
}

export async function captureTaskChat({
  titanId,
  task,
  closed,
}: {
  titanId: string
  task: string
  closed(): boolean
}): Promise<number> {
  await prepareEvents({ titanId })

  if (closed()) {
    return 0
  }

  const state = loadTitan({ titanId }).state
  const card = state.cards[task]

  if (!card) {
    return 0
  }

  const newest = load({
    path: join(
      taskFolder({
        titanId,
        task,
      }),
      'task.log',
    ),
  }).newestChatAt
  const from = newest === undefined ? undefined : Date.parse(newest) - CATCH_UP_OVERLAP_MS
  const transcript = nativeWindow({
    sources: nativeSources({
      titanId,
      state,
      card: task,
    }),
    from,
    tools: true,
  }).entries
  const events = [
    ...scanEvents({
      titanId,
      cardId: task,
      types: [
        'titan.message',
        'card.replied',
      ],
    }),
  ]

  return await appendTaskChat({
    titanId,
    task,
    closed,
    entries: inConversationOrder({
      entries: [
        ...eventEntries({
          events,
          task,
        }),
        ...transcriptChat({
          entries: transcript,
          state,
          authored: taskInputs({
            card,
            events,
            state,
          }),
        }),
      ],
    }),
  })
}
