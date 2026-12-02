import { readMemory, saveMemory } from '#memory/files.ts'
import { TitanError } from '#store/errors.ts'
import type { CommandRequest } from './dispatch.ts'

// `memory read <file>` and `memory save <file> <text>`: the page's Memory view. A save replaces the file as it is on disk.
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
  ] = args
  const reading = action === 'read' && args.length === 2
  const saving = action === 'save' && args.length === 3

  if (file === undefined || !(reading || saving)) {
    throw new TitanError({
      message: 'memory expects read <file> or save <file> <text>',
      code: 'VALIDATION_ERROR',
    })
  }

  if (saving) {
    saveMemory({
      file,
      text: text!,
    })
  }

  send({
    ws,
    message: {
      type: 'receipt',
      id,
      text: saving ? text : readMemory({ file }),
    },
  })
}
