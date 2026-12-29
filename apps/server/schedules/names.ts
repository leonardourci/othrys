export const SCHEDULE_NAME = 'schedule'
export const MOST_HOURS = 24
export const SCHEDULES_LABEL = 'Schedules'
export const TITAN_REMOVED = 'Titan was removed'

export const PREVIOUS_RUN_NEEDS_OWNER = 'Previous run still needs you'
const FORMER_WORDS = 'Previous run needs you'

export const needsOwner = ({ detail }: { detail?: string }) =>
  detail === PREVIOUS_RUN_NEEDS_OWNER || detail === FORMER_WORDS
