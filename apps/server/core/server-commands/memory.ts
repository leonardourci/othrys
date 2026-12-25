import { createHash } from 'node:crypto'
import { DOCUMENTS } from '#documents/files.ts'
import { readDocument, saveDocument } from '#documents/list.ts'
import { readMemory, saveMemory } from '#memory/files.ts'
import { TitanError } from '#store/errors.ts'
import type { CommandRequest } from './dispatch.ts'

const sha256 = ({ text }: { text: string }) => createHash('sha256').update(text)
  .digest('hex')

export function memoryCommand({
  ws,
  id,
  args,
  send,
}: Omit<CommandRequest, 'fail'>) {
  const [
    action,
    file,
    text,
    replacedHash,
  ] = args
  const reading = action === 'read' && args.length === 2
  const saving = action === 'save' && args.length === 4 && text !== undefined

  if (file === undefined || !(reading || saving)) {
    throw new TitanError({
      message: 'memory expects read <file>, or save <file> <text> <SHA-256 of the text it replaces>',
      code: 'VALIDATION_ERROR',
    })
  }

  const [
    read,
    save,
  ] = file.startsWith(DOCUMENTS) ? [
    readDocument,
    saveDocument,
  ] : [
    readMemory,
    saveMemory,
  ]

  if (saving) {
    if (sha256({ text: read({ file }) }) !== replacedHash) {
      throw new TitanError({
        message: `${file} changed since you opened it`,
        code: 'REVISION_CONFLICT',
      })
    }

    save({
      file,
      text,
    })
  }

  send({
    ws,
    message: {
      type: 'receipt',
      id,
      text: saving ? text : read({ file }),
    },
  })
}
