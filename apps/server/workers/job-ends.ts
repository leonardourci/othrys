import { background } from '#app/background.ts'
import { runProcess } from '#app/run-process.ts'
import { currentWorkerLine } from '#messages/final-report.ts'
import { loadTitan } from '#store/store.ts'
import type { Card } from '#tasks/model.ts'
import { taskDone } from '#tasks/select.ts'
import type { Host, Live } from '#workers/hosting/host-types.ts'
import { waitingCardInput } from './model.ts'
import { agentMark } from '#workers/own-stops/folder.ts'
import { sessionId } from './session-attachments.ts'

const CHECK_MS = 30_000
const TMUX_TIMEOUT_MS = 5000
const NO_SERVER = /no server running|No such file or directory/

interface TmuxSession {
  key: string
  agent: string
  name: string
}

interface Watch {
  since: string
  sessions: TmuxSession[]
}

async function tmuxSessions(): Promise<TmuxSession[] | undefined> {
  const listed = await runProcess({
    command: 'tmux',
    args: [
      'list-sessions',
      '-F',
      '#{session_created}-#{session_id} #{@othrys-agent} #{session_name}',
    ],
    timeout: TMUX_TIMEOUT_MS,
  })

  if (listed.status === 0) {
    return listed.stdout.split('\n').filter(Boolean)
      .map(line => {
        const [
          key = '',
          agent = '',
          ...name
        ] = line.split(' ')

        return {
          key: key.replace(
            '$',
            '',
          ),
          agent,
          name: name.join(' '),
        }
      })
  }

  // KEEP: tmux's server ends with its last session.
  return NO_SERVER.test(listed.stderr) ? [] : undefined
}

// Tells a worker that waits when a tmux session it started has ended, since a job can end without a message of its own.
export function createJobEndChecks({
  titanId,
  stallDelay,
  live,
  closing,
  send,
}: {
  titanId: string
  stallDelay: number
  live: Map<string, Live>
  closing(): boolean
  send: Host['send']
}) {
  const watches = new Map<string, Watch>()
  let checking = false

  const waitsSince = ({ card }: { card: Card }): string | undefined => {
    const line = currentWorkerLine({ card })

    if (line?.code !== 'waiting' || card.agent?.host !== 'othrys'
      || card.hidden || taskDone({ card })) {
      return undefined
    }

    const entry = live.get(sessionId({ agent: card.agent }))
    const messageOnItsWay = !!entry?.untaken.size
      || card.replies?.some(reply => waitingCardInput({ reply }))

    if (entry?.activity === 'working' || messageOnItsWay) {
      return undefined
    }

    return `${card.turnStartedAt} ${line.at} ${line.off}`
  }

  const waiting = () => new Map(Object.values(loadTitan({ titanId }).state.cards).flatMap(card => {
    const since = waitsSince({ card })

    return since ? [
      [
        card.id,
        since,
      ] as const,
    ] : []
  }))

  const observe = async () => {
    if (!waiting().size) {
      watches.clear()

      return
    }

    const sessions = await tmuxSessions()

    if (!sessions || closing()) {
      return
    }

    const waitingNow = waiting()

    for (const task of watches.keys()) {
      if (!waitingNow.has(task)) {
        watches.delete(task)
      }
    }

    for (const [
      task,
      since,
    ] of waitingNow) {
      const mark = agentMark({ agent: task })
      const own = sessions.filter(({ agent }) => agent === mark)
      const before = watches.get(task)
      watches.set(
        task,
        {
          since,
          sessions: own,
        },
      )
      const alive = new Set(own.map(({ key }) => key))
      const sameWait = before?.since === since
      const ended = sameWait ? before.sessions.filter(({ key }) => !alive.has(key)) : []

      if (!ended.length) {
        continue
      }

      const names = ended.map(({ name }) => name).join(', ')
      background({
        name: 'ended job notice',
        context: {
          titanId,
          taskId: task,
        },
        run: () => send({
          card: task,
          text: ended.length > 1
            ? `Your tmux sessions ${names} have ended.`
            : `Your tmux session ${names} has ended.`,
          actor: 'othrys',
          inputId: `job-ended:${task}:${ended[0]!.key}`,
        }),
      })
    }
  }

  const check = async () => {
    if (checking || closing()) {
      return
    }

    checking = true

    try {
      await observe()
    } finally {
      checking = false
    }
  }

  const timer = setInterval(
    () => background({
      name: 'ended job check',
      context: { titanId },
      run: check,
    }),
    Math.min(
      stallDelay / 4,
      CHECK_MS,
    ),
  )
  timer.unref()

  return { close: () => clearInterval(timer) }
}
