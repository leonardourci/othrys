import type { Host, Live } from '#core/host-types.ts'
import type { Writer } from '#core/writer.ts'
import { TitanError } from '#store/errors.ts'
import { sessionCommand } from './session-seam.ts'
import type { Card } from '#tasks/model.ts'
import { harnessControls } from './controls.ts'
import type { AgentRef } from './model.ts'
import { nativeIdle } from './native-session.ts'
import { sessionId } from './session-attachments.ts'

// A setting changed on a hosted agent: recorded, applied to its live process, or the process replaced once it settles.
export function createLiveSettings({
  live,
  write,
  hosted,
  record,
  retire,
}: {
  live: Map<string, Live>
  write<T>({ fn }: { fn: ({ writer }: { writer: Writer }) => T }): Promise<T>
  hosted({
    writer,
    ref,
  }: {
    writer: Writer
    ref: string
  }): Card & { agent: AgentRef }
  record({
    writer,
    agent,
    input,
    actor,
  }: {
    writer: Writer
    agent: AgentRef
    input: Record<string, unknown>
    actor: string
  }): void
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
    const card = await write({
      fn: ({ writer }) => {
        const card = hosted({
          writer,
          ref,
        })
        const controls = harnessControls({
          provider: card.agent.provider,
          hosted: true,
        })
        const control = controls?.controls.find(c => c.setting === setting)

        if (!control || !control.options.some(o => o.value === value)) {
          throw new TitanError({
            message: `${setting} cannot be ${value}`,
            code: 'VALIDATION_ERROR',
          })
        }

        record({
          writer,
          agent: card.agent,
          input: { settings: { [setting]: value } },
          actor,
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
