import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Meta } from '#cli/command-meta.ts'
import type { ProposedChange } from '#github/file-change.ts'
import { applyDecision } from '#store/decision.ts'
import { TitanError } from '#store/errors.ts'
import type { Decision } from '#store/model.ts'
import { titanExists } from '#store/store.ts'
import { withWriter } from '#store/writer.ts'
import { planDeliveryChange } from '#tasks/delivery/plans.ts'
import { planTaskChange } from '#tasks/plans.ts'
import { decidePush } from '#tasks/push.ts'
import type { ConfigurationField } from './model.ts'
import { openCard } from './overview.ts'
import { settingUnit } from './setting-unit.ts'

type Settings = Record<string, unknown>
type Fields = Record<string, ConfigurationField>

function shortValue({ value }: { value: unknown }): string | undefined {
  if (typeof value === 'boolean') {
    return value ? 'on' : 'off'
  }

  return typeof value === 'number' || typeof value === 'string' ? String(value) : undefined
}

function changeTitle({
  project,
  before,
  after,
  fields,
}: {
  project: string
  before: Settings
  after: Settings
  fields: Fields
}): string {
  const names = new Set([
    ...Object.keys(before),
    ...Object.keys(after),
  ])
  const changes = [...names].map(name => ({
    name,
    from: before[name] ?? fields[name]?.default,
    to: after[name] ?? fields[name]?.default,
  })).filter(({
    from,
    to,
  }) => !isDeepStrictEqual(
    from,
    to,
  ))
  const [only] = changes

  if (!only) {
    return `${project}: no deslop setting changed`
  }

  if (changes.length > 1) {
    return `${project}: ${changes.length} deslop settings changed`
  }

  const from = shortValue({ value: only.from })
  const to = shortValue({ value: only.to })
  const unit = settingUnit({ name: only.name })
  const what = from !== undefined && to !== undefined
    ? `${from} → ${to}${unit ? ` ${unit}` : ''}`
    : 'changed'

  return `${project}: deslop “${fields[only.name]?.title ?? only.name}” ${what}`
}

const changeBrief = ({
  project,
  change,
}: {
  project: string
  change: ProposedChange
}) => `The deslop configuration of ${project} was changed in Othrys. Pull request #${change.number} holds the change and has no worker.

\`\`\`diff
${change.lines}
\`\`\`

Read it and merge it. When something is wrong with it, start a worker here: the branch is \`${change.branch}\`. If the repository needs deslop's mark, that worker runs deslop on the branch.`

// The Titan reads and merges the pull request, so its card starts without a worker.
export async function cardForChange({
  project,
  titans,
  change,
  before,
  after,
  fields,
  meta,
}: {
  project: string
  titans: string[]
  change: ProposedChange
  before: Settings
  after: Settings
  fields: Fields
  meta: Meta
}): Promise<void> {
  const prefix = `deslop-configuration:${project}:${change.number}:`
  const open = openCard({
    prefix,
    titans,
  })
  const titanId = open?.titan ?? titans.find(titan => titanExists({ titanId: titan }))

  if (!titanId) {
    throw new TitanError({
      message: `Pull request #${change.number} is open, but ${project} has no Titan to merge it`,
      code: 'NOT_FOUND',
    })
  }

  const title = changeTitle({
    project,
    before,
    after,
    fields,
  })
  const brief = changeBrief({
    project,
    change,
  })
  const id = meta.id ?? randomUUID()
  const task = open?.id ?? `task-${randomUUID()}`
  const step = ({ name }: { name: string }) => ({
    ...meta,
    id: `${id}:${name}`,
  })

  await withWriter({
    titanId,
    fn: ({ writer }) => {
      const apply = ({ decision }: { decision: Decision }) => applyDecision({
        writer,
        decision,
      })

      if (open) {
        apply({
          decision: decidePush({
            state: writer.state,
            key: writer.state.cards[task]!.key,
            input: { title },
            meta: step({ name: 'title' }),
          }),
        })
        apply({
          decision: planTaskChange({
            state: writer.state,
            operation: {
              op: 'task.brief',
              task,
              brief,
            },
            meta: step({ name: 'brief' }),
            titanId,
          }),
        })
      } else {
        apply({
          decision: planTaskChange({
            state: writer.state,
            operation: {
              op: 'task.create',
              key: `${prefix}${id}`,
              title,
              project,
              brief,
              noStart: true,
            },
            meta: {
              ...step({ name: 'card' }),
              reason: 'its pull request only waits to be merged',
            },
            titanId,
            cardId: task,
          }),
        })
      }

      apply({
        decision: planDeliveryChange({
          state: writer.state,
          operation: {
            op: 'link',
            task,
            url: change.url,
          },
          meta: step({ name: 'link' }),
        }),
      })
    },
  })
}
