import { useContext, useRef, type RefObject } from 'react'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { Button, NativeInput, ReadOnlyFields } from '#web-shared/ui/controls.tsx'
import { Popover } from '#web-shared/ui/popover.tsx'
import type { ComposerFieldHandle } from './composer-field.tsx'

export function ComposerAdd({ field }: { field: RefObject<ComposerFieldHandle | null> }) {
  const readOnly = useContext(ReadOnlyFields)
  const files = useRef<HTMLInputElement>(null)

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
          field.current?.attach({ files: chosen })
        }}
      />
    </>
  )
}
