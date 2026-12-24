import { useState } from 'react'
import { Button, Input } from '#web-shared/ui/controls.tsx'

// A polis's name has no capitals and no spaces, so what the owner types becomes one that fits.
const fitting = ({ text }: { text: string }) => text.trim().toLowerCase()
  .replace(
    /\s+/g,
    '-',
  )

export function PolisName({
  name,
  rename,
}: {
  name: string
  rename({ to }: { to: string }): Promise<boolean>
}) {
  const [
    editing,
    setEditing,
  ] = useState(false)
  // The new name shows at once and gives way when the settings bring it or refuse it.
  const [
    renamed,
    setRenamed,
  ] = useState<string>()
  const shown = renamed ?? name

  const save = async ({ text }: { text: string }) => {
    const to = fitting({ text })
    setEditing(false)

    if (!to || to === name) {
      return
    }

    setRenamed(to)

    if (!await rename({ to })) {
      setRenamed(undefined)
    }
  }

  return editing ? (
    <Input
      autoFocus
      aria-label={`Name of ${name}`}
      className="-ml-1.75 h-7.5 max-w-60 px-1.5 py-0 font-brand text-pane font-bold"
      defaultValue={shown}
      spellCheck={false}
      onFocus={event => event.target.select()}
      onBlur={event => void save({ text: event.target.value })}
      onKeyDown={event => {
        if (event.key === 'Enter') {
          event.preventDefault()
          event.currentTarget.blur()
        } else if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          event.currentTarget.value = name
          event.currentTarget.blur()
        }
      }}
    />
  ) : (
    <Button
      className="-ml-1.5 h-7.5 min-w-0 cursor-text px-1.5 py-0 font-brand text-pane font-bold"
      title="Click to rename"
      aria-label={`Rename ${shown}`}
      onClick={() => setEditing(true)}
    >
      <span className="truncate">{shown}</span>
    </Button>
  )
}
