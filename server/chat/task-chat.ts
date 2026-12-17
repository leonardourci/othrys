import { join } from 'node:path'
import { prepareEvents, scanEvents } from '#core/event-log.ts'
import { nativeHome } from '#core/native-home.ts'
import { nativeJson } from '#core/native-state.ts'
import { loadTitan } from '#core/store.ts'
import { taskFiles } from '#store/file-home.ts'
import { othrysHome } from '#store/paths.ts'
import { CHAT_KIND, type LogFact } from '#store/log.ts'
import { nativeSources, nativeWindow } from '#titan/native-window.ts'
import { eventEntries, transcriptChat } from './capture.ts'
import { ensureOutputs, flushOutputs, load, queueChatWrite, shapeEntry, type ChatInput, type PendingOutputs } from './log.ts'

const OVERLAP_MS = 60_000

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

function appendTaskChat({
  titanId,
  task,
  entries,
}: {
  titanId: string
  task: string
  entries: ChatInput[]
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
      const state = load({ path })
      const outputs = new Map<string, PendingOutputs>()
      const facts: LogFact[] = []

      for (const entry of entries) {
        if (state.ids.has(entry.id)) {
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
          text: line.text,
          summary: line.summary,
          src: line.src,
          full: line.full,
        }

        state.ids.add(line.id)

        if (line.at > (state.newestChatAt ?? '')) {
          state.newestChatAt = line.at
        }

        facts.push(nativeJson({ value: fact }))
      }

      if (!facts.length) {
        return 0
      }

      await ensureOutputs({ dir })
      await flushOutputs({ outputs })
      await nativeHome().files.changeTask({
        titan: titanId,
        task,
        decide: () => facts,
      })

      return facts.length
    },
  })
}

export async function captureTaskChat({
  titanId,
  task,
}: {
  titanId: string
  task: string
}): Promise<number> {
  await prepareEvents({ titanId })

  const state = loadTitan({ titanId }).state
  const newest = load({
    path: join(
      taskFolder({
        titanId,
        task,
      }),
      'task.log',
    ),
  }).newestChatAt
  const from = newest === undefined ? undefined : Date.parse(newest) - OVERLAP_MS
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
      types: ['titan.message'],
    }),
  ].filter(event => event.type === 'titan.message' && event.data.task === task)

  return await appendTaskChat({
    titanId,
    task,
    entries: [
      ...eventEntries({ events }),
      ...transcriptChat({
        entries: transcript,
        state,
      }),
    ].sort((
      a,
      b,
    ) => a.at.localeCompare(b.at)),
  })
}
