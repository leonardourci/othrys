import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'
import { writeClipboard } from '#web-shared/clipboard.ts'
import { useEffect, useEffectEvent, useState, type MouseEvent } from 'react'
import { Button } from './controls.tsx'
import { IconButton } from './icon-button.tsx'

const RESULTS = {
  copied: 'Copied',
  failed: 'Could not copy',
}
const SHOWN_MS = 1500

// Every copy action in the app goes through this button, so each one shows a check mark or says it failed.
export function CopyButton({
  label,
  caption,
  className = '',
  afterCopied,
  ...copied
}: {
  label: string
  // Shows the action as text beside the icon, in a span with this class.
  caption?: string
  className?: string
  // Runs once the check mark has been shown, for a selection bar that should close afterwards.
  afterCopied?(): void
} & ({ text(): string | Promise<string> } | { write(): Promise<void> })) {
  const [
    result,
    setResult,
  ] = useState<'copied' | 'failed' | null>(null)
  const shown = useEffectEvent(({ copiedNow }: { copiedNow: boolean }) => {
    setResult(null)

    if (copiedNow) {
      afterCopied?.()
    }
  })
  useEffect(
    () => {
      if (!result) {
        return
      }

      const timer = setTimeout(
        () => shown({ copiedNow: result === 'copied' }),
        SHOWN_MS,
      )

      return () => clearTimeout(timer)
    },
    [result],
  )
  const title = (result && RESULTS[result]) || label
  const icon = result === 'copied' ? 'check' : 'copy'
  // eslint-disable-next-line othrys/object-params -- React owns the button event signature.
  const copy = async (event: MouseEvent<HTMLButtonElement>) => {
    // Inside a summary, a click would also fold the row.
    event.preventDefault()

    try {
      await ('write' in copied ? copied.write() : writeClipboard({ content: copied.text() }))
      setResult('copied')
    } catch {
      setResult('failed')
    }
  }
  const state = {
    'className': `copy-button data-copied:text-green ${className}`,
    'data-copied': result === 'copied' || undefined,
    // eslint-disable-next-line othrys/object-params -- React owns the button event signature.
    'onMouseDown': (event: MouseEvent<HTMLButtonElement>) => event.preventDefault(),
    'onClick': copy,
  }

  if (caption === undefined) {
    return (
      <IconButton
        {...state}
        label={title}
        icon={icon}
        iconSize={ICON_SIZE.inline}
        size="copy"
        title={title}
      />
    )
  }

  return (
    <Button {...state} aria-label={title} data-ui-action={icon}>
      <Icon name={icon} size={ICON_SIZE.inline} />
      <span className={caption}>{(result && RESULTS[result]) || 'Copy'}</span>
    </Button>
  )
}
