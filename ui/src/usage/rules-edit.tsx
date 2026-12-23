import type { Command } from '#web-app/connection.ts'
import type { Candidate } from '#workers/dispatch-config.ts'
import type { PlanWindow } from '#workers/provider.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { AccountModelPicker, providerFor } from '#web-workers/account-model-picker.tsx'
import { ConfirmRemove, useStartsNow } from '#web-workers/dispatch-settings.tsx'
import { DISPATCH_CHANGED, showingAfter, useDispatchDocument, useTitanDispatch } from '#web-workers/heads-dispatch.ts'
import { runsOutBefore } from './plan-windows.tsx'

interface AccountQuota {
  name: string
  windows: PlanWindow[]
  runsOutAt?: string
}

const weekday = ({ at }: { at: string }) => new Date(at).toLocaleDateString(
  undefined,
  { weekday: 'short' },
)

export function Rules({
  command,
  accounts = [],
  notify,
}: {
  command: Command
  accounts?: AccountQuota[]
  notify({ text }: { text: string }): void
}) {
  const {
    snapshot,
    resource,
  } = useDispatchDocument({ command })
  const { effective } = useTitanDispatch({ command })
  const base = snapshot.view
  const starts = useStartsNow({
    command,
    document: base?.document,
    ready: !!base,
  })

  if (!base || !effective) {
    return null
  }

  const rules: [string, Candidate[]][] = [
    [
      'default',
      base.document.default,
    ],
    ...Object.entries(base.document.rules).map(([
      name,
      rule,
    ]): [string, Candidate[]] => [
      name,
      rule.candidates,
    ]),
  ]

  const write = ({
    name,
    candidates,
  }: {
    name: string
    candidates: Candidate[]
  }) => {
    const patch = name === 'default' ? { default: candidates } : { rules: { [name]: { candidates } } }

    resource.write({
      command: showingAfter({ command }),
      name: 'rule',
      args: [
        'apply',
        '--json',
        JSON.stringify({
          version: 1,
          expected: { revision: base.revision },
          patch,
        }),
        '--event-id',
        crypto.randomUUID(),
      ],
      patch,
      targets: ['dispatch'],
    }).then(
      () => window.dispatchEvent(new Event(DISPATCH_CHANGED)),
      (error: Error) => notify({ text: error.message }),
    )
  }

  return (
    <section className="usage-rules flex flex-col" aria-label="Dispatch rules">
      <h3 className="eyebrow">Dispatch rules</h3>
      {starts?.error && <p className="text-meta text-red" role="status">{starts.error}</p>}
      <ul className="flex flex-col">
        {rules.map(([
          name,
          candidates,
        ]) => {
          const now = starts?.now?.find(item => item.rule === name)
          const picked = now?.candidate

          return (
            <li key={name} className="usage-rule flex flex-col gap-1.5 border-t border-subtle py-2 first:border-t-0" data-rule={name}>
              <b className="font-mono">{name}</b>
              <span className="flex flex-wrap items-center gap-1.5">
                {candidates.map((
                  candidate,
                  index,
                ) => {
                  const label = candidate.account && effective.accounts[candidate.account]?.label
                  const accountName = label ?? candidate.account ?? candidate.harness
                  const quota = accounts.find(item => item.name === candidate.account)
                  const out = quota && runsOutBefore(quota)

                  return (
                    <span
                      key={index}
                      className={`usage-candidate inline-flex items-center rounded-md bg-raised text-meta [&_.button]:min-h-6 [&_.button]:px-1.5 [&_.button]:py-0.5 [&_.button]:text-meta ${out ? 'opacity-60' : ''}`}
                      data-picked={picked === index || undefined}
                    >
                      <AccountModelPicker
                        label={`${name} candidate ${index + 1}`}
                        modelLabel="Model"
                        agent={candidate}
                        account={candidate.account}
                        effective={effective}
                        command={command}
                        connected
                        trigger={(
                          <span className="inline-flex items-center gap-1">
                            {picked === index && <Icon name="check" size={ICON_SIZE.badge} />}
                            <Icon
                              name={providerFor({ harness: candidate.harness }).icon}
                              size={ICON_SIZE.badge}
                            />
                            <span className="font-mono">{accountName}</span>
                            {candidate.model && <span className="text-muted">{candidate.model}</span>}
                            {out && <span className="font-bold text-red">out {weekday({ at: out })}</span>}
                          </span>
                        )}
                        change={({ next }) => write({
                          name,
                          candidates: candidates.map((
                            item,
                            position,
                          ) => position === index ? next : item),
                        })}
                      />
                      <ConfirmRemove
                        label={`Remove ${name} candidate ${index + 1}`}
                        question="Remove?"
                        then=".usage-add-candidate .button"
                        disabled={candidates.length < 2}
                        remove={() => write({
                          name,
                          candidates: candidates.filter((
                            _,
                            position,
                          ) => position !== index),
                        })}
                      />
                    </span>
                  )
                })}
                <span className="usage-add-candidate inline-flex rounded-md bg-raised [&_.button]:min-h-6 [&_.button]:px-1.5 [&_.button]:py-0.5">
                  <AccountModelPicker
                    label={`Add ${name} candidate`}
                    modelLabel="Model"
                    agent={{ harness: 'claude' }}
                    effective={effective}
                    command={command}
                    connected
                    trigger={<Icon name="plus" size={ICON_SIZE.badge} />}
                    change={({ next }) => write({
                      name,
                      candidates: [
                        ...candidates,
                        next,
                      ],
                    })}
                  />
                </span>
              </span>
              {now && now.candidate === undefined && <span className="usage-rule-blocked text-meta text-red">Cannot start now: {now.reason}</span>}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
