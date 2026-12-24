import { readSettingsText, saveSettingsText } from '#settings/text.ts'
import { TitanError } from '#store/errors.ts'
import type { CommandRequest } from './dispatch.ts'

export async function settingsTextCommand({
  ws,
  id,
  args,
  send,
}: Omit<CommandRequest, 'fail'>) {
  const [
    action,
    text,
    revision,
  ] = args
  const reading = action === 'read' && args.length === 1
  const saving = action === 'save' && args.length === 3

  if (!reading && !saving) {
    throw new TitanError({
      message: 'settings-text expects read, or save <text> <revision>',
      code: 'VALIDATION_ERROR',
    })
  }

  send({
    ws,
    message: {
      type: 'receipt',
      id,
      ...reading ? readSettingsText() : await saveSettingsText({
        text: text!,
        revision: Number(revision),
        meta: {
          actor: 'owner',
          at: new Date().toISOString(),
          id,
        },
      }),
    },
  })
}
