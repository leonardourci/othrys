import { TITAN_CARD } from '#titan/identity.ts'

export const nightSubjectKey = ({
  taskId,
  titanId,
}: {
  taskId: string
  titanId: string
}) =>
  taskId === TITAN_CARD ? `${titanId}:${taskId}` : taskId
