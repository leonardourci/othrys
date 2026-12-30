import type { Host, Live } from '#workers/hosting/host-types.ts'
import type { Writer } from '#store/writer.ts'
import { applyDecision } from '#store/decision.ts'
import { decidePush } from '#tasks/push.ts'
import { TitanError } from '#store/errors.ts'
import { sessionCommand } from '#workers/session-seam.ts'
import type { Card } from '#tasks/model.ts'
import { harnessControls } from './controls.ts'
import type { AgentRef } from '#workers/model.ts'
import { nativeIdle } from './native-session.ts'
import { harnessOf } from './providers.ts'
import type { ModelOption } from './provider.ts'
import { sessionId } from '#workers/session-attachments.ts'

// A setting changed on a hosted agent: recorded, applied to its live process, or the process replaced once it settles.
export function createLiveSettings({
  live,
  write,
  hosted,
  retire,
  models,
}: {
  models({
    harness,
    account,
  }: {
    harness: ReturnType<typeof harnessOf>
    account?: string
  }): Promise<ModelOption[]>
  live: Map<string, Live>
  write<T>({ fn }: { fn: ({ writer }: { writer: Writer }) => T }): Promise<T>
  hosted({
    writer,
    ref,
  }: {
    writer: Writer
    ref: string
  }): Card & { agent: AgentRef }
  retire({
    key,
    entry,
  }: {
    key: string
    entry: Live
  }): void
}) {
  const set: Host['set'] = async ({
    card: ref,
    setting,
    value,
    actor,
  }) => {
    const target = await write({
      fn: ({ writer }) => hosted({
        writer,
        ref,
      }),
    })
    const controls = harnessControls({
      provider: target.agent.provider,
      hosted: true,
    })
    const control = controls?.controls.find(candidate => candidate.setting === setting)
    let allowed = control?.options.some(option => option.value === value) ?? false

    if (!allowed && setting === 'model') {
      const offered = await models({
        harness: harnessOf({ provider: target.agent.provider }),
        account: target.agent.account,
      }).catch((): ModelOption[] => [])
      allowed = offered.some(model => model.value === value
        || model.resolvedModel === value)
    }

    const card = await write({
      fn: ({ writer }) => {
        const card = hosted({
          writer,
          ref,
        })
        const sameAccount = card.agent.provider === target.agent.provider
          && card.agent.account === target.agent.account

        if (!sameAccount || !allowed) {
          throw new TitanError({
            message: `${setting} cannot be ${value}`,
            code: 'VALIDATION_ERROR',
          })
        }

        applyDecision({
          writer,
          decision: decidePush({
            state: writer.state,
            key: card.key,
            input: {
              agent: card.agent,
              settings: { [setting]: value },
            },
            meta: {
              actor,
              at: new Date().toISOString(),
            },
          }),
        })

        return card
      },
    })
    const key = sessionId({ agent: card.agent })
    const running = live.get(key)

    if (!running) {
      return
    }

    try {
      if (!running.session) {
        throw new Error('Provider is still loading')
      }

      await sessionCommand({
        entry: running,
        command: {
          kind: 'set',
          setting,
          value,
        },
      })
    } catch {
      // Some settings require replacing the process after its native work settles.
      running.stale = true

      const settled = running.session && nativeIdle({ work: running.session.snapshot().work })

      if (running.activity !== 'working' && settled) {
        retire({
          key,
          entry: running,
        })
      }
    }
  }

  return { set }
}
