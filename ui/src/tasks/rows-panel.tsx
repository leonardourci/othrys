import { useState, type ReactNode } from 'react'
import type { ViewPreferences } from '#preferences/model.ts'
import { WidthGrip } from '#web-preferences/width-grip.tsx'
import { runtimeStyle } from '#web-shared/ui/runtime-style.ts'

export function RowsPanel({
  view,
  save,
  children,
}: {
  view: ViewPreferences
  save({ patch }: { patch: Record<string, unknown> }): Promise<boolean>
  children: ReactNode
}) {
  const [
    width,
    setWidth,
  ] = useState<number | null>(null)

  return (
    <div
      className="titan-main relative flex min-h-0 min-w-rows-min flex-1 flex-col max-phone:w-screen! max-phone:min-w-0 max-phone:flex-none"
      style={runtimeStyle({ width: width ?? view.rowsWidth })}
    >
      {children}
      <WidthGrip
        label="Resize project rows"
        field="rowsWidth"
        inside
        view={view}
        save={save}
        preview={({ value }) => setWidth(value)}
      />
    </div>
  )
}
