export const OWNER_FILE = 'owner.md'
export const WORKERS_FILE = 'workers.md'
export const ARCHIVE_FILE = 'archive.md'
export const INSCRIBE_COMPACT_COMMAND = '/inscribe-compact'
export const AUTOMATIC_INSCRIBE_PREFIX = 'inscribe:auto:'
export const automaticInscribeInput = ({ id }: { id: string }) =>
  id.startsWith(AUTOMATIC_INSCRIBE_PREFIX)

const AUTOMATIC_COMPACTION = new RegExp(`^manual:(${AUTOMATIC_INSCRIBE_PREFIX}.+):compact(?::\\d+)?$`)

// KEEP: A compaction that has to be requested again gets a numbered ID, which still names its pass.
export const automaticCompactionPass = ({ id }: { id: string }): string | undefined =>
  AUTOMATIC_COMPACTION.exec(id)?.[1]
