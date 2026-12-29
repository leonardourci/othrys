import { useContext, useRef, type RefObject } from 'react'
import { fileBlock } from '#chat/attachments.ts'
import { MAX_MESSAGE_BYTES } from '#connection/server-protocol.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button, NativeInput, ReadOnlyFields } from '#web-shared/ui/controls.tsx'
import { Popover } from '#web-shared/ui/popover.tsx'
import type { ComposerFieldHandle } from './composer-field.tsx'
import { useComposerSources } from './composer-sources.tsx'

async function textBlock({ file }: { file: File }): Promise<string> {
  if (file.size > MAX_MESSAGE_BYTES) {
    throw new Error(`${file.name} exceeds the 64 KiB message limit.`)
  }

  const text = new TextDecoder(
    'utf-8',
    { fatal: true },
  ).decode(await file.arrayBuffer())

  if (text.includes('\0')) {
    throw new Error(`${file.name} is not a UTF-8 text file.`)
  }

  return fileBlock({
    name: file.name,
    text,
  })
}

export function ComposerAdd({
  field,
  insert,
}: {
  field: RefObject<ComposerFieldHandle | null>
  insert({ block }: { block: string }): void
}) {
  const readOnly = useContext(ReadOnlyFields)
  const { notify } = useComposerSources()
  const files = useRef<HTMLInputElement>(null)

  const add = async ({ chosen }: { chosen: File[] }) => {
    const images = chosen.filter(file => file.type.startsWith('image/'))
    const texts = chosen.filter(file => !images.includes(file))

    if (images.length) {
      field.current?.attach({ files: images })
    }

    if (!texts.length) {
      return
    }

    try {
      const blocks = await Promise.all(texts.map(file => textBlock({ file })))
      insert({ block: blocks.join('\n\n') })
    } catch (error) {
      notify({ text: error instanceof Error ? error.message : 'Could not read the selected files.' })
    }
  }

  return (
    <>
      <Popover
        disabled={readOnly}
        label="Add to message"
        className="composer-add shrink-0 [&>.button]:size-(--spacing-composer-control) [&>.button]:min-h-(--spacing-composer-control) [&>.button]:justify-center [&>.button]:p-0 [&>.popover-panel]:w-max! [&>.popover-panel]:p-1.25! [&>.popover-panel>.button]:flex [&>.popover-panel>.button]:w-full [&>.popover-panel>.button]:justify-start [&>.popover-panel>.button]:gap-2 [&>.popover-panel>.button]:whitespace-nowrap"
        trigger={<Icon name="paperclip" size={ICON_SIZE.toolbar} />}
      >
        {({ close }) => (
          <>
            <Button
              onClick={() => {
                close(); files.current?.click()
              }}
            >
              <Icon name="paperclip" size={ICON_SIZE.control} />Insert files or images
            </Button>
            <Button
              onClick={() => {
                close(); field.current?.mention()
              }}
            >
              <Icon name="mention" size={ICON_SIZE.control} />Mention
            </Button>
          </>
        )}
      </Popover>
      <NativeInput
        ref={files}
        type="file"
        multiple
        hidden
        aria-label="Insert files or images"
        onChange={({ target }) => {
          const chosen = [...(target.files ?? [])]
          target.value = ''
          void add({ chosen })
        }}
      />
    </>
  )
}
