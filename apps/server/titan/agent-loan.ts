import { harnessAccount } from '#accounts/account-choice.ts'
import { accountOut, tryAgainNow } from '#accounts/account-waits.ts'
import type { Candidate } from '#accounts/dispatch-config.ts'
import { fullModelName } from '#accounts/model-catalog.ts'
import { quotaResetTime } from '#accounts/quota-state.ts'
import { requireAccount, titanDispatch } from '#accounts/titan-dispatch.ts'
import { decideChatLine } from '#chat/chat-line.ts'
import type { Meta } from '#cli/command-meta.ts'
import { allowsAccount, titanLimit } from './limit.ts'
import { applyDecision } from '#store/decision.ts'
import type { TitanState } from '#store/model.ts'
import { background } from '#app/background.ts'
import type { SettingsChange } from '#settings/file.ts'
import { titanIds } from '#store/home-migration.ts'
import { withWriter, type Writer } from '#store/writer.ts'
import type { AgentConfig } from '#workers/model.ts'
import { agentLastUsed, titanAgent } from './agent-choice.ts'
import { accountLeftText, withPick } from './agent-to-run.ts'
import { titanConfig } from './config.ts'
import { TITAN_CARD } from './identity.ts'
import type { TitanAgentLoan, TitanIdentity } from './model.ts'
import { titanEvent } from './titan.ts'

const QUOTE_LENGTH = 120

function agentWords({ agent }: { agent: AgentConfig }): string {
  const settings = [
    agent.model && fullModelName({ model: agent.model }),
    agent.effort,
  ].filter(Boolean).join(', ')
  const name = agent.account ?? agent.harness

  return settings ? `${name} (${settings})` : name
}

function loanWords({
  agent,
  loan,
}: {
  agent: AgentConfig
  loan: TitanAgentLoan
}): string {
  const until = loan.until ? ` until ${quotaResetTime({ at: loan.until })}` : ''
  const quote = loan.ask?.text.replaceAll(
    /\s+/g,
    ' ',
  ).trim()
  const shown = quote && quote.length > QUOTE_LENGTH ? `${quote.slice(
    0,
    QUOTE_LENGTH,
  )}…` : quote
  const allowed = shown ? `, as you allowed: “${shown}”` : ''

  return `Titan runs on ${agentWords({ agent })} from its next turn${until}${allowed}`
}

function saveIdentity({
  writer,
  titanId,
  meta,
  titan,
  line,
}: {
  writer: Writer
  titanId: string
  meta: Meta
  titan: TitanIdentity
  line?: string
}): void {
  const decision = titanEvent({
    state: writer.state,
    cardId: TITAN_CARD,
    meta,
    change: {
      type: 'titan.configured',
      data: {
        ...titanConfig({
          state: writer.state,
          id: titanId,
        }),
        titan,
      },
    },
  })
  applyDecision({
    writer,
    decision,
  })

  if (line && 'event' in decision) {
    applyDecision({
      writer,
      decision: decideChatLine({
        state: writer.state,
        id: `${decision.event.id}:line`,
        text: line,
      }),
    })
  }
}

function pickedAccount({
  state,
  agent,
}: {
  state: TitanState
  agent: Candidate
}): string | undefined {
  const { harness } = agent
  const effective = titanDispatch({ state })
  const account = agent.account ?? harnessAccount({
    effective,
    harness,
  }) ?? harnessAccount({
    effective: {
      ...effective,
      limit: undefined,
    },
    harness,
  })
  requireAccount({
    effective,
    harness,
    prefer: account,
  })

  return account
}

export async function chooseTitanAgent({
  titanId,
  pick,
  meta,
  loan: asked,
}: {
  titanId: string
  pick: Candidate
  meta: Meta
  loan?: Pick<TitanAgentLoan, 'until' | 'ask'>
}): Promise<{ stateSeq: number }> {
  return await withWriter({
    titanId,
    fn: ({ writer }) => {
      const { state } = writer

      if (meta.id && Object.hasOwn(
        state.eventIds,
        meta.id,
      )) {
        return { stateSeq: state.seq }
      }

      const {
        loan: running,
        ...titan
      } = titanConfig({
        state,
        id: titanId,
      }).titan
      const present = titanAgent({ state })
      const agent = withPick({
        present,
        pick,
      })
      const account = pickedAccount({
        state,
        agent,
      })
      const next: TitanIdentity = {
        ...titan,
        agent,
      }

      if (account !== undefined) {
        agent.account = account
        tryAgainNow({ account })
      }

      const isOneOff = account !== undefined && !allowsAccount({
        limit: titanLimit({ titanId }),
        account,
      })

      if (isOneOff) {
        next.oneOffs = [
          ...new Set([
            ...titan.oneOffs ?? [],
            account,
          ]),
        ]
      }

      if (asked) {
        next.loan = {
          ...asked,
          earlier: running?.earlier ?? present,
        }
      }

      saveIdentity({
        writer,
        titanId,
        meta,
        titan: next,
        line: next.loan && loanWords({
          agent,
          loan: next.loan,
        }),
      })

      return { stateSeq: writer.state.seq }
    },
  })
}

export function keepAgentsAtWork({
  before,
  after,
  actor,
  at,
}: SettingsChange): void {
  const savesFirstRules = !before.dispatch && after.dispatch !== undefined
  const rulesChooseForTitans = after.dispatch?.rules?.titan !== undefined

  if (!savesFirstRules || rulesChooseForTitans) {
    return
  }

  background({
    name: 'keep agents at work',
    run: () => Promise.all(titanIds().map(titanId => withWriter({
      titanId,
      fn: ({ writer }) => {
        const agent = agentLastUsed({ state: writer.state })
        const { titan } = titanConfig({
          state: writer.state,
          id: titanId,
        })

        if (agent && !titan.agent) {
          saveIdentity({
            writer,
            titanId,
            meta: {
              actor,
              at,
            },
            titan: {
              ...titan,
              agent,
            },
          })
        }
      },
    }))),
  })
}

export function followAccountList({
  writer,
  titanId,
  at,
}: {
  writer: Writer
  titanId: string
  at: string
}): void {
  const { state } = writer
  const { titan } = titanConfig({
    state,
    id: titanId,
  })
  const limit = titanLimit({ titanId })
  const agent = titanAgent({ state })
  const left = titan.agent?.account
  const moves = left !== undefined && left !== agent.account
  const oneOffs = titan.oneOffs?.filter(account => !(moves && account === left) && !allowsAccount({
    limit,
    account,
  }))

  if (!moves && oneOffs?.length === titan.oneOffs?.length) {
    return
  }

  saveIdentity({
    writer,
    titanId,
    meta: {
      at,
      actor: 'othrys',
    },
    titan: {
      ...titan,
      agent: moves ? agent : titan.agent,
      oneOffs: oneOffs?.length ? oneOffs : undefined,
    },
    line: moves ? accountLeftText({
      who: 'Titan',
      account: agentWords({ agent }),
      left,
    }) : undefined,
  })
}

const refusesWork = ({
  account,
  model,
}: AgentConfig): boolean => account !== undefined && accountOut({
  account,
  model,
})

function endLoan({
  writer,
  titanId,
  meta,
}: {
  writer: Writer
  titanId: string
  meta: Meta
}): AgentConfig | undefined {
  const {
    loan,
    ...titan
  } = titanConfig({
    state: writer.state,
    id: titanId,
  }).titan

  if (!loan) {
    return undefined
  }

  saveIdentity({
    writer,
    titanId,
    meta,
    titan: {
      ...titan,
      agent: loan.earlier,
    },
    line: `Titan goes back to ${agentWords({ agent: loan.earlier })} from its next turn`,
  })

  return loan.earlier
}

export async function endLoanNow({
  titanId,
  meta,
}: {
  titanId: string
  meta: Meta
}): Promise<AgentConfig | undefined> {
  return await withWriter({
    titanId,
    fn: ({ writer }) => endLoan({
      writer,
      titanId,
      meta,
    }),
  })
}

const loanDue = ({
  state,
  at,
}: {
  state: TitanState
  at: string
}): boolean => {
  const until = state.config?.titan.loan?.until

  return until !== undefined && Date.parse(until) <= Date.parse(at)
}

const LOAN_RETRY_MS = 15_000

// A loan that is over but whose earlier agent cannot work yet is tried again after a while.
export function loanDeadline({
  state,
  now,
}: {
  state: TitanState
  now: number
}): number | undefined {
  const until = titanConfig({ state }).titan.loan?.until

  if (until === undefined) {
    return undefined
  }

  const at = Date.parse(until)

  return at > now ? at : now + LOAN_RETRY_MS
}

export async function endDueLoan({
  titanId,
  state,
  at,
}: {
  titanId: string
  state: TitanState
  at: string
}): Promise<void> {
  if (!loanDue({
    state,
    at,
  })) {
    return
  }

  await withWriter({
    titanId,
    fn: ({ writer }) => {
      const { titan } = titanConfig({
        state: writer.state,
        id: titanId,
      })
      const { loan } = titan
      const stillDue = loanDue({
        state: writer.state,
        at,
      })

      if (!loan || !stillDue) {
        return
      }

      const meta = {
        at,
        actor: 'othrys',
      }

      if (!refusesWork(loan.earlier)) {
        endLoan({
          writer,
          titanId,
          meta,
        })

        return
      }

      if (loan.held) {
        return
      }

      const present = agentWords({ agent: titanAgent({ state: writer.state }) })
      const earlier = agentWords({ agent: loan.earlier })
      saveIdentity({
        writer,
        titanId,
        meta,
        titan: {
          ...titan,
          loan: {
            ...loan,
            held: true,
          },
        },
        line: `Titan stays on ${present} for now: ${earlier} takes no work yet. It goes back once that account does`,
      })
    },
  })
}
