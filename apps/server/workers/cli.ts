import { requirePremiumRequest } from '#accounts/premium-request.ts'
import { OVERRIDE_FIELDS, overrideOf, type Override } from '#accounts/dispatch.ts'
import { TitanError } from '#store/errors.ts'
import type { TitanEvent, TitanState } from '#store/model.ts'
import type { Output } from '#cli/cli-support.ts'
import type { Meta } from '#cli/command-meta.ts'
import { loadTitan } from '#store/store.ts'
import { sendReply } from '#messages/reply.ts'
import { taskPrompt } from './worker-brief.ts'
import { selfSession } from './session-attachments.ts'
import { requestEnv } from '#cli/request-context.ts'

export function startOverride({
  values,
}: {
  values: Record<string, unknown>
}): Override | undefined {
  const { fast } = values

  if (fast !== undefined && fast !== 'on' && fast !== 'off') {
    throw new TitanError({
      message: '--fast takes on or off',
      code: 'VALIDATION_ERROR',
    })
  }

  const named = OVERRIDE_FIELDS.filter(name => name !== 'fast' && values[name] !== undefined)
  const empty = named.find(name => !String(values[name]).trim())

  if (empty) {
    throw new TitanError({
      message: `--${empty} needs a value`,
      code: 'VALIDATION_ERROR',
    })
  }

  return overrideOf({
    value: Object.fromEntries([
      ...named.map(name => [
        name,
        values[name],
      ]),
      ...(fast === undefined ? [] : [
        [
          'fast',
          fast === 'on',
        ],
      ]),
    ]),
  })
}

export const START_FLAGS = [
  'via',
  'level',
  'harness',
  'account',
  'model',
  'effort',
  'fast',
  'prompt',
  'tool',
  'in-place',
  'command',
  'once',
]

export const flagGiven = ({ value }: { value: unknown }) =>
  Array.isArray(value) ? value.length > 0 : value !== undefined && value !== false

export function startFlags({
  values,
  titanId,
  meta,
}: {
  values: Record<string, unknown>
  titanId: string
  meta: Meta
}) {
  requirePremiumRequest({
    titanId,
    ...meta,
    level: values.level as string | undefined,
    harness: values.harness as string | undefined,
    account: values.account as string | undefined,
    model: values.model as string | undefined,
    ask: values.ask as string | undefined,
    message: values.message as string | undefined,
  })

  return {
    via: values.via as string | undefined,
    level: values.level as string | undefined,
    ask: values.ask as string | undefined,
    harness: values.harness as string | undefined,
    override: startOverride({ values }),
    once: Boolean(values.once),
    tools: values.tool as string[] | undefined,
    prompt: values.prompt as string | undefined,
    inPlace: Boolean(values['in-place']),
    commandName: values.command as string | undefined,
  }
}

type Attachment = Extract<TitanEvent, { type: 'task.session' }>

// Attachment is durable even when delivery fails.
export async function afterAttach({
  titanId,
  result,
  attachment,
  meta,
}: {
  titanId: string
  result: Output
  attachment: Attachment
  meta: Meta
}): Promise<Output> {
  if (!attachment.data.brief) {
    return result
  }

  const state = loadTitan({ titanId }).state

  try {
    const brief = await sendReply({
      titanId,
      request: {
        card: attachment.cardId,
        text: await taskPrompt({
          titanId,
          card: state.cards[attachment.cardId]!,
        }),
        expectedSession: attachment.data.session,
        actor: meta.actor,
        id: `brief:${attachment.id}`,
      },
    })

    return {
      ...result,
      brief,
    }
  } catch (error) {
    return {
      ...result,
      brief: {
        state: 'failed',
        detail: error instanceof Error ? error.message : String(error),
      },
      help: ['The attachment was recorded; inspect the task before retrying its brief with the same --event-id'],
    }
  }
}

export function sessionRef({
  state,
  ref,
}: {
  state: TitanState
  ref: string
}): string {
  return ref === 'self'
    ? selfSession({
      state,
      here: {
        tmuxPane: requestEnv().TMUX_PANE,
        herdrPane: requestEnv().HERDR_PANE_ID,
      },
    }).id
    : ref
}
