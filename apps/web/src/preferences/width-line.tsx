import type { ViewPreferences } from '#preferences/model.ts'
import { VIEW_SIZE_LIMITS } from '#preferences/view.ts'
import { Resize, type PanelEdge, type PanelSize } from '#web-shared/ui/resize.tsx'

const px = ({ value }: { value: string }) => parseFloat(value)

const panelWidths = ({ panel }: { panel: HTMLElement }): PanelSize => {
  const titan = panel.closest<HTMLElement>('.titan-workspace')!
  const rows = titan.querySelector<HTMLElement>('.titan-main')!
  const freeWindowWidth = innerWidth - titan.offsetWidth
  const rowsMin = px({ value: getComputedStyle(rows).minWidth })
  const availableRowsWidth = panel === rows ? 0 : rows.offsetWidth - rowsMin

  return {
    now: panel.offsetWidth,
    min: px({ value: getComputedStyle(panel).minWidth }),
    max: panel.offsetWidth + freeWindowWidth + availableRowsWidth,
  }
}

export function WidthLine({
  label,
  field,
  edge,
  view,
  save,
  preview,
}: {
  label: string
  field: 'titanWidth' | 'rowsWidth'
  edge?: PanelEdge
  view: ViewPreferences
  save({ patch }: { patch: Record<string, unknown> }): Promise<boolean>
  preview({ value }: { value: number | null }): void
}) {
  return (
    <Resize
      label={label}
      edge={edge}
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
