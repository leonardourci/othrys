import type { AgentSession } from './agents.ts'
import { until, type Othrys, type Titan } from './othrys.ts'
import { appendRecords } from './transcripts.ts'

export const MINUTE_MS = 60_000

export const minutesFrom = ({
  time,
  minutes,
}: {
  time: string
  minutes: number
}) => new Date(Date.parse(time) + minutes * MINUTE_MS).toISOString()

interface SavedTimes {
  spans: {
    state: string
    from: string
  }[]
  commands: {
    from: string
    to: string
  }[]
}

async function savedTimes({
  titan,
  key,
}: {
  titan: Titan
  key: string
}): Promise<SavedTimes> {
  const times = await titan.owner({
    args: [
      'task',
      'times',
      key,
    ],
  })

  return times as unknown as SavedTimes
}

export async function workedTask({
  titan,
  key,
}: {
  titan: Titan
  key: string
}): Promise<{
  id: string
  worked: string
  worker: AgentSession
}> {
  const { worker } = await titan.startTask({ key })
  const worked = await until({
    what: 'the first turn to be saved as ended',
    check: async () => {
      const { spans } = await savedTimes({
        titan,
        key,
      })

      return spans.at(-1)?.state === 'idle' && spans.find(span => span.state === 'running')?.from
    },
  })
  const { id } = await titan.task({ key })

  return {
    id: id as string,
    worked,
    worker,
  }
}

export async function holdTurn({
  app,
  titan,
  key,
}: {
  app: Othrys
  titan: Titan
  key: string
}): Promise<{
  started: string
  release(): void
}> {
  const turn = app.claude.plan({
    titan: titan.id,
    reply: 'Checked.',
    hold: true,
  })
  await titan.owner({
    args: [
      'task',
      'send',
      key,
      '--text',
      'check it again',
      '--harness',
      'claude',
    ],
  })
  const started = await until({
    what: 'the held turn to be saved as running',
    check: async () => {
      const { spans } = await savedTimes({
        titan,
        key,
      })
      const last = spans.at(-1)

      return last?.state === 'running' && last.from
    },
  })

  return {
    started,
    release: turn.release,
  }
}

export async function runLongCommand({
  app,
  titan,
  key,
  worker,
  command,
}: {
  app: Othrys
  titan: Titan
  key: string
  worker: AgentSession
  command: string
}): Promise<SavedTimes['commands'][number]> {
  const {
    started,
    release,
  } = await holdTurn({
    app,
    titan,
    key,
  })
  await appendRecords({
    session: worker,
    records: [
      {
        type: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: `toolu_${key}`,
            name: 'Bash',
            input: { command },
          },
        ],
        fields: {
          timestamp: minutesFrom({
            time: started,
            minutes: -0.5,
          }),
        },
      },
      {
        type: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: `toolu_${key}`,
            content: 'ok',
          },
        ],
        fields: { timestamp: started },
      },
    ],
  })
  release()

  return until({
    what: 'the command to be saved',
    check: async () => {
      const { commands } = await savedTimes({
        titan,
        key,
      })

      return commands[0]
    },
  })
}
