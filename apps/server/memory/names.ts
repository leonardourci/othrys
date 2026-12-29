export const OWNER_FILE = 'owner.md'
export const WORKERS_FILE = 'workers.md'
export const ARCHIVE_FILE = 'archive.md'
export const NIGHT_RULES = 'hypnos.md'
export const BEFORE_TITANS_FILE = 'backups/before-titans.json'
export const INSCRIBE_COMPACT_COMMAND = '/inscribe-compact'
export const AUTOMATIC_INSCRIBE_PREFIX = 'inscribe:auto:'
export const automaticInscribeInput = ({ id }: { id: string }) =>
  id.startsWith(AUTOMATIC_INSCRIBE_PREFIX)

const FIRST_OR_NUMBERED_COMPACTION = new RegExp(`^manual:(${AUTOMATIC_INSCRIBE_PREFIX}.+):compact(?::\\d+)?$`)

export const automaticCompactionPass = ({ id }: { id: string }): string | undefined =>
  FIRST_OR_NUMBERED_COMPACTION.exec(id)?.[1]
