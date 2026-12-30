import { existsSync } from 'node:fs'
import { readableTitans } from '#store/home-migration.ts'
import { applyDecision } from '#store/decision.ts'
import { loadTitan } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import { allowsAccount, titanLimit } from '#titan/limit.ts'
import type { Card } from '#tasks/model.ts'
import { decideChatLine } from '#chat/chat-line.ts'
import { keptUsages, readAccount, USAGE_MS, type AccountUsage, type QuotaWindow } from './usage.service.ts'
import { accountOut, accountsOut, noteRoom } from './account-waits.ts'
import { accountStanding, agentsOnAccounts, compareQuota } from './account-room.ts'
import { countAgentUse } from './agent-use.ts'
import { effectiveDispatch, loginFolder } from './dispatch-config.ts'
import { quotaResetTime, RUNS_OUT_ID_PREFIX, windowWords } from './quota-state.ts'
import { workersOn } from './quota-warning.ts'

const TELL_AHEAD_MS = 5 * 60 * 60_000
const RESET_STEP_MS = 10 * 60_000

const MIN_PERCENT_USED_TO_TELL = 10

type EmptyingWindow = QuotaWindow & {
  emptyAt: string
  resetsAt: string
}

function emptyingWindow({ usage }: { usage: AccountUsage }): EmptyingWindow | undefined {
  const soon = Date.now() + TELL_AHEAD_MS

  for (const window of usage.reading?.windows ?? []) {
    const {
      emptyAt,
      resetsAt,
    } = window
    const tells = !window.forModel && window.used >= MIN_PERCENT_USED_TO_TELL

    if (!tells || !emptyAt || !resetsAt) {
      continue
    }

    if (Date.parse(emptyAt) <= soon && Date.parse(resetsAt) > Date.now()) {
      return {
        ...window,
        emptyAt,
        resetsAt,
      }
    }
  }

  return undefined
}

const lineId = ({
  account,
  window,
}: {
  account: string
  window: EmptyingWindow
}) => {
  const reset = Math.round(Date.parse(window.resetsAt) / RESET_STEP_MS) * RESET_STEP_MS

  return `${RUNS_OUT_ID_PREFIX}${account}:${window.label}:${new Date(reset).toISOString()}`
}

async function readAccounts({ names }: { names: string[] }): Promise<void> {
  const { accounts } = effectiveDispatch()
  const readable = names.flatMap(name => accounts[name] ?? []).filter(account => {
    const hasPlan = account.provider === 'claude' || account.provider === 'codex'

    return hasPlan && existsSync(loginFolder({ account }))
  })
  await Promise.all(readable.map(account => readAccount({
    account,
    maxAgeMs: USAGE_MS,
  })))
}

interface OtherAccount {
  name: string
  harness: string
  words: string
  priority: number
  projectedExhaustion: boolean
  agents: number
}

async function roomElsewhere({
  titanId,
  account,
}: {
  titanId: string
  account: string
}): Promise<OtherAccount[]> {
  const limit = titanLimit({ titanId })
  const others = Object.keys(effectiveDispatch().accounts).filter(name => name !== account)
  const names = others.filter(name => allowsAccount({
    limit,
    account: name,
  }))
  await readAccounts({ names })
  const agents = agentsOnAccounts()

  const found = keptUsages().flatMap(usage => {
    const effective = usage.reading?.effective
    const candidate = names.includes(usage.name) && effective
    const leaving = emptyingWindow({ usage }) || accountOut({ account: usage.name })

    if (!candidate || leaving) {
      return []
    }

    const working = agents.get(usage.name) ?? 0

    const {
      room,
      priority,
      projectedExhaustion,
      keepsRoom,
      sparesRoom,
      words,
    } = accountStanding({
      name: usage.name,
      scopes: [effective],
      windows: usage.reading?.windows,
      agents: working,
      limit,
    })
    const mayVisit = !keepsRoom || sparesRoom
    const hasRoom = room !== undefined && room.left > 0 && mayVisit

    return hasRoom && priority !== undefined ? [
      {
        name: usage.name,
        harness: usage.provider,
        words,
        priority,
        projectedExhaustion,
        agents: working,
      },
    ] : []
  })

  return found.toSorted((
    a,
    b,
  ) => compareQuota({
    left: a,
    right: b,
  }))
}

function moveWords({
  cards,
  others,
}: {
  cards: Card[]
  others: OtherAccount[]
}): string {
  const [best] = others
  const [card] = cards

  if (!best || !card) {
    return 'No other account of this Titan has room.'
  }

  const room = others.map(({
    name,
    words,
  }) => `${name} (${words})`).join('; ')
  const command = `othrys send --task ${card.id} --account ${best.name} --about update --text "Continue on this account."`

  return `Room elsewhere: ${room}. This moves the first task there, also while it works: \`${command}\``
}

function runsOutText({
  usage,
  window,
  cards,
  others,
}: {
  usage: AccountUsage
  window: EmptyingWindow
  cards: Card[]
  others: OtherAccount[]
}): string {
  const limit = windowWords({ window: window.label })
  const empty = quotaResetTime({ at: window.emptyAt })
  const reset = quotaResetTime({ at: window.resetsAt })
  const tasks = cards.map(card => `${card.id} (${card.title})`).join(', ')
  const move = moveWords({
    cards,
    others,
  })

  return `At this pace ${usage.label} runs out of ${limit} at about ${empty}, before the reset at ${reset}. At work on it: ${tasks}. ${move}`
}

export async function tellAccountsRunningOut(): Promise<void> {
  const usages = keptUsages()
  const agents = agentsOnAccounts()

  for (const usage of usages) {
    if (usage.reading) {
      countAgentUse({
        account: usage.name,
        reading: usage.reading,
        agents: agents.get(usage.name) ?? 0,
      })
    }

    const left = usage.reading?.effective?.effectivePercentRemaining

    const reading = usage.reading
    const isFreshAndUsable = reading?.auth === 'usable' && !reading.failed && !reading.retryAfter

    if (reading && left !== undefined && isFreshAndUsable) {
      noteRoom({
        account: usage.name,
        hasRoom: left > 0,
        readAt: reading.readAt,
      })
    }

    const window = emptyingWindow({ usage })

    if (!window) {
      continue
    }

    const id = lineId({
      account: usage.name,
      window,
    })

    for (const titanId of readableTitans()) {
      const { state } = loadTitan({ titanId })
      const cards = workersOn({
        state,
        account: usage.name,
        limit: window.label,
      })

      if (!cards.length || state.eventIds[id] !== undefined) {
        continue
      }

      const text = runsOutText({
        usage,
        window,
        cards,
        others: await roomElsewhere({
          titanId,
          account: usage.name,
        }),
      })
      await withWriter({
        titanId,
        fn: ({ writer }) => {
          if (writer.state.eventIds[id] === undefined) {
            applyDecision({
              writer,
              decision: decideChatLine({
                state: writer.state,
                id,
                text,
                quotaAccount: usage.name,
              }),
            })
          }
        },
      })
    }
  }
}

export async function checkAccountsAtWork(): Promise<void> {
  await readAccounts({
    names: [
      ...new Set([
        ...agentsOnAccounts().keys(),
        ...accountsOut(),
      ]),
    ],
  })
  await tellAccountsRunningOut()
}
