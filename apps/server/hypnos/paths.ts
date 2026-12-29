import { join } from 'node:path'
import { taskFolderName } from '#store/task-index.ts'
import type { HypnosPeriod } from './model.ts'
import { othrysHome } from '#store/paths.ts'

export const hypnosDir = () => join(
  othrysHome(),
  'hypnos',
)

export interface PeriodLocation {
  titanId: string
  period: HypnosPeriod
}

export const periodDir = ({
  titanId,
  period,
}: PeriodLocation) => join(
  hypnosDir(),
  titanId,
  taskFolderName({
    task: `task-${period.id}`,
    at: period.startedAt,
  }),
)
