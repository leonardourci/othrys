import type { HypnosHistoryReceipt } from '#hypnos/page.ts'
import type { HypnosPeriod } from '#hypnos/model.ts'
import { filterRows, prepareRow } from '#chat/suggestion-matches.ts'
import { clock } from '#web-shared/time.ts'
import { Icon, ICON_SIZE } from '#web-shared/icons.tsx'
import { Button } from '#web-shared/ui/controls.tsx'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { SearchedList, useListSearch } from '#web-shared/ui/searched-list.tsx'
import { ErrorBanner } from '#web-shared/ui/status-message.tsx'
import { usePeriodRead, type SummaryConnection } from './summary-read.ts'
import { useHypnosView } from './view.tsx'

export function periodLabel({ period }: { period: HypnosPeriod }) {
  const date = ({ at }: { at: string }) => new Date(at).toLocaleDateString(
    [],
    {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    },
  )
  const start = date({ at: period.startedAt })
  const from = `${start} · ${clock({ at: period.startedAt })}`
  const end = period.endedAt

  if (!end) {
    return `${from} to now`
  }

  const until = date({ at: end })
  const day = until === start ? '' : `${until} · `

  return `${from} to ${day}${clock({ at: end })}`
}

export function SummaryHistory({
  command,
  connected,
  close,
}: SummaryConnection & { close(): void }) {
  const view = useHypnosView()
  const search = useListSearch()
  const {
    value,
    error,
  } = usePeriodRead<HypnosHistoryReceipt>({
    command,
    connected,
  })
  const periods = value?.periods ?? []
  const warnings = periods.flatMap(item => item.warnings)
  const rows = periods.flatMap(({
    period,
    summary,
  }) => {
    if (!summary) {
      return []
    }

    const title = periodLabel({ period })
    const status = `Updated ${clock({ at: summary.at })}`

    return prepareRow({
      item: {
        title,
        status,
        id: period.id,
      },
      fallback: [
        period.id,
        period.startedAt,
        period.endedAt,
        status,
      ].join(' '),
    })
  })
  const matches = filterRows({
    rows,
    query: search.query,
  }).map(match => match.row.item)

  const open = ({ index }: { index: number }) => {
    const item = matches[index]

    if (item) {
      close()
      view.openSummary({
        titanId: view.titanId,
        period: item.id,
      })
    }
  }

  return (
    <Dialog
      title={<span className="font-sans">Past summaries</span>}
      close={close}
      className="h-usage-window-height w-dialog-wide overflow-hidden"
    >
      {error && <ErrorBanner role="alert">{error}</ErrorBanner>}
      {!!warnings.length && <ErrorBanner role="alert">{warnings.join(' ')}</ErrorBanner>}
      <SearchedList
        label="Search summaries"
        search={search}
        hits={matches.length}
        open={open}
        pending={!value && !error}
      >
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2">
          {!value && !error && <p role="status">Reading history…</p>}
          {value && !rows.length && <p role="status">No saved summaries yet.</p>}
          {matches.map((
            item,
            index,
          ) => (
            <Button
              key={item.id}
              {...search.row({ index })}
              className="w-full justify-start py-3 text-left data-marked:bg-hover"
              onClick={() => open({ index })}
            >
              <span className="min-w-0 flex-1 wrap-anywhere">
                <span className="block font-medium">{item.title}</span>
                <span className="block text-meta text-muted">{item.status}</span>
              </span>
              <Icon name="chevron_right" size={ICON_SIZE.inline} />
            </Button>
          ))}
        </div>
      </SearchedList>
    </Dialog>
  )
}
