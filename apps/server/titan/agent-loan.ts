import { accountOut } from '#accounts/account-waits.ts'
import { effectiveDispatch, type Candidate } from '#accounts/dispatch-config.ts'
import { quotaResetTime } from '#accounts/quota-state.ts'
import { requireAccount, titanDispatch } from '#accounts/titan-dispatch.ts'
import { decideChatLine } from '#chat/chat-line.ts'
import type { Meta } from '#cli/command-meta.ts'
import { polisFor, requireInPolis } from '#poleis/poleis.service.ts'
import { applyDecision } from '#store/decision.ts'
import { TitanError } from '#store/errors.ts'
import type { TitanState } from '#store/model.ts'
import { loadTitan } from '#store/store.ts'
import { withWriter, type Writer } from '#store/writer.ts'
import type { AgentConfig } from '#workers/model.ts'
import { agentLastUsed, titanCandidate, withAccount } from './agent-choice.ts'
import { titanConfig } from './config.ts'
import { TITAN_CARD } from './identity.ts'
import type { TitanAgentLoan, TitanIdentity } from './model.ts'
import { titanEvent } from './titan.ts'

const QUOTE_LENGTH = 120

const withoutUnset = ({ agent }: { agent: Candidate }): Candidate =>
  Object.fromEntries(Object.entries(agent).filter(([
    , value,
  ]) => value !== undefined)) as unknown as Candidate

// The agent Titan's next turn runs on, with the account, model and effort it leaves open filled in.
export function presentAgent({ state }: { state: TitanState }): Candidate {
  const chosen = withAccount({
    state,
    agent: titanCandidate({
      state,
      dispatch: effectiveDispatch().dispatch,
    }),
  })
  const used = agentLastUsed({ state })

  if (used?.harness !== chosen.harness) {
    return withoutUnset({ agent: chosen })
  }

  return withoutUnset({
    agent: {
      ...chosen,
      model: chosen.model ?? used.model,
      effort: chosen.effort ?? used.effort,
    },
  })
}

function agentWords({ agent }: { agent: AgentConfig }): string {
  const settings = [
    agent.model,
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

// Saves the agent Titan runs on from its next turn. Without a loan the choice stands, and it ends a loan that was running.
export async function chooseTitanAgent({
  titanId,
  chosen,
  meta,
  loan: asked,
}: {
  titanId: string
  chosen: Candidate
  meta: Meta
  loan?: Pick<TitanAgentLoan, 'until' | 'ask'>
}): Promise<{ stateSeq: number }> {
  const { state } = loadTitan({ titanId })

  if (chosen.account) {
    requireInPolis({
      limit: polisFor({ titanId }),
      account: chosen.account,
    })
  }

  const account = requireAccount({
    effective: titanDispatch({ state }),
    harness: chosen.harness,
    prefer: chosen.account,
  }).name

  return await withWriter({
    titanId,
    fn: ({ writer }) => {
      if (meta.id && Object.hasOwn(
        writer.state.eventIds,
        meta.id,
      )) {
        return { stateSeq: writer.state.seq }
      }

      const {
        loan: running,
        ...titan
      } = titanConfig({
        state: writer.state,
        id: titanId,
      }).titan

      if (asked) {
        const agent = withoutUnset({
          agent: {
            ...chosen,
            account,
          },
        })
        const loan: TitanAgentLoan = {
          ...asked,
          earlier: running?.earlier ?? presentAgent({ state: writer.state }),
        }
        saveIdentity({
          writer,
          titanId,
          meta,
          titan: {
            ...titan,
            agent,
            loan,
          },
          line: loanWords({
            agent,
            loan,
          }),
        })

        return { stateSeq: writer.state.seq }
      }

      const before = titan.agent ?? writer.state.titanAgent
      let agent = chosen

      if (before?.harness === chosen.harness
        && (before.account ?? withAccount({
          agent: before,
          state: writer.state,
        }).account) !== account) {
        agent = {
          ...before,
          ...chosen,
        }

        if (chosen.account === undefined) {
          delete agent.account
        }
      }

      saveIdentity({
        writer,
        titanId,
        meta,
        titan: {
          ...titan,
          agent,
        },
      })

      return { stateSeq: writer.state.seq }
    },
  })
}

function refusesWork({
  agent,
  state,
}: {
  agent: AgentConfig
  state: TitanState
}): boolean {
  try {
    const { account } = withAccount({
      agent,
      state,
    })

    return account !== undefined && accountOut({
      account,
      model: agent.model,
    })
  } catch (error) {
    if (error instanceof TitanError) {
      return true
    }

    throw error
  }
}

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

      if (!refusesWork({
        agent: loan.earlier,
        state: writer.state,
      })) {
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

      const present = agentWords({ agent: presentAgent({ state: writer.state }) })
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
