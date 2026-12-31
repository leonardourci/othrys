import { readSettingsFile } from '#settings/file.ts'
import { accountLabel } from './account-choice.ts'
import { fullModelName } from './model-catalog.ts'
import { readLedger, type SpendLine } from './spend-ledger.ts'
import { sumTokens } from './spend-read.ts'
import { TURN_USES, type TurnUse } from './turn-uses.ts'

export const PERIODS = [
  'today',
  'week',
  'month',
] as const
export type Period = (typeof PERIODS)[number]

const TITAN_TURNS = '$titan'
const HELPER = '$helper'

const USE_LABELS: Record<TurnUse, string> = {
  drawing: 'Drawings',
  computer: 'Computer use',
}

type Cut = 'titans' | 'projects' | 'accounts' | 'uses'

interface SpentItem {
  name: string
  label: string
  tokens: number
  cached: number
  within: Partial<Record<Cut, {
    name: string
    label: string
    tokens: number
  }[]>>
}

export function periodStart({
  period,
  now,
}: {
  period: Period
  now: Date
}): Date {
  const start = new Date(
    now.getFullYear(),
    now.getMonth(),
    period === 'month' ? 1 : now.getDate(),
  )

  if (period === 'week') {
    start.setDate(start.getDate() - start.getDay())
  }

  return start
}

const keysOf = ({
  cut,
  line,
}: {
  cut: Cut
  line: SpendLine
}): string[] => {
  if (cut === 'uses') {
    return line.uses ?? []
  }

  if (cut === 'titans') {
    return [line.titan]
  }

  if (cut === 'projects') {
    if (line.helper) {
      return [HELPER]
    }

    return [line.project ?? (line.task ? '' : TITAN_TURNS)]
  }

  return [line.account ?? '']
}

const total = ({ line }: { line: SpendLine }) => sumTokens({ tokens: line.tokens })

const cachedOf = ({ lines }: { lines: SpendLine[] }) => lines.reduce(
  (
    sum,
    line,
  ) => sum + line.tokens.cacheRead,
  0,
)

const CUTS: Cut[] = [
  'titans',
  'projects',
  'accounts',
  'uses',
]

export function spentUsage({
  period,
  now = new Date(),
}: {
  period: Period
  now?: Date
}) {
  const from = periodStart({
    period,
    now,
  })
  const month = `${from.getFullYear()}-${String(from.getMonth() + 1).padStart(
    2,
    '0',
  )}`
  const lines = readLedger({ from: month }).filter(line => Date.parse(line.at) >= from.getTime())
  const {
    titans,
    accounts,
  } = readSettingsFile().document

  const labelOf = ({
    cut,
    name,
  }: {
    cut: Cut
    name: string
  }) => {
    if (cut === 'accounts') {
      return accountLabel({
        name,
        account: accounts?.[name],
      })
    }

    if (cut === 'uses') {
      return USE_LABELS[name as TurnUse]
    }

    return cut === 'titans' ? titans[name]?.name ?? name : name
  }

  const sorted = <T extends { tokens: number }>({ items }: { items: T[] }) => items.sort((
    a,
    b,
  ) => b.tokens - a.tokens)

  const cutBy = ({ cut }: { cut: Cut }): SpentItem[] => {
    const alwaysListed = cut === 'uses' ? TURN_USES : []
    const groups = new Map<string, SpendLine[]>(alwaysListed.map(name => [
      name,
      [],
    ]))

    for (const line of lines) {
      for (const name of keysOf({
        cut,
        line,
      })) {
        const group = groups.get(name)

        if (group) {
          group.push(line)
        } else {
          groups.set(
            name,
            [line],
          )
        }
      }
    }

    return sorted({
      items: [...groups].map(([
        name,
        group,
      ]) => ({
        name,
        label: labelOf({
          cut,
          name,
        }),
        tokens: group.reduce(
          (
            sum,
            line,
          ) => sum + total({ line }),
          0,
        ),
        cached: cachedOf({ lines: group }),
        within: Object.fromEntries(CUTS.filter(other => other !== cut).map(other => {
          const inner = new Map<string, number>()

          for (const line of group) {
            for (const key of keysOf({
              cut: other,
              line,
            })) {
              inner.set(
                key,
                (inner.get(key) ?? 0) + total({ line }),
              )
            }
          }

          return [
            other,
            sorted({
              items: [...inner].map(([
                innerName,
                tokens,
              ]) => ({
                name: innerName,
                label: labelOf({
                  cut: other,
                  name: innerName,
                }),
                tokens,
              })),
            }),
          ]
        })),
      })),
    })
  }

  return {
    period,
    from: from.toISOString(),
    tokens: lines.reduce(
      (
        sum,
        line,
      ) => sum + total({ line }),
      0,
    ),
    ...Object.fromEntries(CUTS.map(cut => [
      cut,
      cutBy({ cut }),
    ])) as Record<Cut, SpentItem[]>,
    helper: helperSpent({
      lines: lines.filter(line => line.helper),
      labelOf,
    }),
  }
}

function helperSpent({
  lines,
  labelOf,
}: {
  lines: SpendLine[]
  labelOf({
    cut,
    name,
  }: {
    cut: Cut
    name: string
  }): string
}) {
  const accounts = new Map<string, SpendLine[]>()

  for (const line of lines) {
    const name = line.account ?? ''
    const group = accounts.get(name)

    if (group) {
      group.push(line)
    } else {
      accounts.set(
        name,
        [line],
      )
    }
  }

  return {
    tokens: lines.reduce(
      (
        sum,
        line,
      ) => sum + total({ line }),
      0,
    ),
    accounts: [...accounts].map(([
      name,
      group,
    ]) => {
      const models = new Map<string, number>()

      for (const line of group) {
        const model = fullModelName({ model: line.model })
        models.set(
          model,
          (models.get(model) ?? 0) + total({ line }),
        )
      }

      const costs = group.flatMap(line => line.cost === undefined ? [] : [line.cost])

      return {
        name,
        label: labelOf({
          cut: 'accounts',
          name,
        }),
        tokens: group.reduce(
          (
            sum,
            line,
          ) => sum + total({ line }),
          0,
        ),
        ...costs.length ? {
          cost: costs.reduce(
            (
              sum,
              cost,
            ) => sum + cost,
            0,
          ),
        } : {},
        models: [...models].map(([
          model,
          tokens,
        ]) => ({
          name: model,
          tokens,
        })).sort((
          a,
          b,
        ) => b.tokens - a.tokens),
      }
    }).sort((
      a,
      b,
    ) => b.tokens - a.tokens),
  }
}
