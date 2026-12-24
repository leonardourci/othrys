import type { ViewPreferences } from '#preferences/model.ts'
import { VIEW_SIZE_LIMITS } from '#preferences/view.ts'
import { Resize, type PanelWidths } from '#web-shared/ui/resize.tsx'

const px = ({ value }: { value: string }) => parseFloat(value)

// A panel grows into the free window; the chat may also take what the rows can give.
const panelWidths = ({ panel }: { panel: HTMLElement }): PanelWidths => {
  const titan = panel.closest<HTMLElement>('.titan-workspace')!
  const rows = titan.querySelector<HTMLElement>('.titan-main')!
  const free = innerWidth - titan.offsetWidth
  const rowsMin = px({ value: getComputedStyle(rows).minWidth })
  const fromRows = panel === rows ? 0 : rows.offsetWidth - rowsMin

  return {
    now: panel.offsetWidth,
    min: px({ value: getComputedStyle(panel).minWidth }),
    max: panel.offsetWidth + free + fromRows,
  }
}

export function WidthGrip({
  label,
  field,
  inside,
  view,
  save,
  preview,
}: {
  label: string
  field: 'titanWidth' | 'rowsWidth'
  inside?: boolean
  view: ViewPreferences
  save({ patch }: { patch: Record<string, unknown> }): Promise<boolean>
  preview({ value }: { value: number | null }): void
}) {
  return (
    <Resize
      label={label}
      inside={inside}
      value={view[field]}
      min={VIEW_SIZE_LIMITS[field].min}
      measure={panelWidths}
      onPreview={preview}
      onCommit={async ({ value }) => {
        const saved = await save({ patch: { [field]: value } })
        preview({ value: null })

        return saved
      }}
      onReset={() => save({ patch: { [field]: null } })}
    />
  )
}
