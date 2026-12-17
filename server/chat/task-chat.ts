import { join } from 'node:path'
import { scanEvents } from '#core/event-log.ts'
import { nativeHome } from '#core/native-home.ts'
import { loadTitan } from '#core/store.ts'
import { taskFiles } from '#store/file-home.ts'
import { othrysHome } from '#store/paths.ts'
import type { LogFact } from '#store/log.ts'
import { nativeSources, nativeWindow } from '#titan/native-window.ts'
import { eventEntries, transcriptChat } from './capture.ts'
import { ensureOutputs, flushOutputs, load, queueWrite, shapeEntry, type ChatInput, type PendingOutputs } from './log.ts'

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

// The task's messages and tool notes, appended to task.log as chat lines; full tool outputs go to the task's outputs folder.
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

  return queueWrite({
    path,
    run: async () => {
      const state = load({ path })
      const outputs = new Map<string, PendingOutputs>()
      const facts: LogFact[] = []

      await ensureOutputs({ dir })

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
        const {
          id,
          at,
        } = line

        state.ids.add(id)

        if (entry.at > (state.newestChatAt ?? '')) {
          state.newestChatAt = entry.at
        }

        // The store takes plain JSON only; a source's unset fields are dropped here.
        facts.push(JSON.parse(JSON.stringify({
          id,
          at,
          by: 'daemon',
          t: 'chat',
          kind: line.kind,
          text: line.text,
          summary: line.summary,
          src: line.src,
          full: line.full,
        })))
      }

      await flushOutputs({ outputs })

      if (facts.length) {
        await nativeHome().files.changeTask({
          titan: titanId,
          task,
          decide: () => facts,
        })
      }

      return facts.length
    },
  })
}

// Brings task.log up to date with the task's sessions and its messages, from just before its last chat line.
export async function captureTaskChat({
  titanId,
  task,
}: {
  titanId: string
  task: string
}): Promise<number> {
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
