import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { memoryPath, readMemory, saveMemory } from '#memory/files.ts'
import { nightIdentityFile, nightRulesFile } from './paths.ts'
import { TitanError } from '#store/errors.ts'

export function nightWorkspace({
  polis,
  create = false,
}: {
  polis: string
  create?: boolean
}) {
  const identityFile = nightIdentityFile({ polis })
  let id = readMemory({ file: identityFile }).trim()

  if (!id && create) {
    id = randomUUID()
    saveMemory({
      file: identityFile,
      text: `${id}\n`,
    })
  }

  if (id && !z.uuid().safeParse(id).success) {
    throw new TitanError({
      message: `memory/${identityFile} does not hold a valid workspace identity`,
      code: 'VALIDATION_ERROR',
    })
  }

  const rulesFile = nightRulesFile({ polis })

  return {
    id: id || undefined,
    rulesFile: memoryPath({ file: rulesFile }),
    rules: readMemory({ file: rulesFile }),
  }
}

export function saveNightRules({
  polis,
  text,
}: {
  polis: string
  text: string
}): void {
  saveMemory({
    file: nightRulesFile({ polis }),
    text,
  })
}
