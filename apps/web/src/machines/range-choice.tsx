import { Segmented } from '#web-shared/ui/segmented.tsx'
import { RANGES, type RangeId } from './ranges.ts'

export function RangeChoice({
  range,
  setRange,
}: {
  range: RangeId
  setRange({ range }: { range: RangeId }): void
}) {
  return (
    <Segmented
      label="Time"
      value={range}
      options={[...RANGES]}
      onChange={({ value }) => setRange({ range: value as RangeId })}
    />
  )
}
