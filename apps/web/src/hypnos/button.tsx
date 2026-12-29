import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { useHypnosView } from './view.tsx'

export function HypnosButton() {
  const view = useHypnosView()

  if (!view.supported) {
    return null
  }

  return (
    <IconButton
      label={view.enabled ? 'Open Hypnos' : 'Hypnos'}
      icon="hypnos"
      onClick={() => view.enabled ? view.open() : view.openRules({ titanId: view.titanId })}
    />
  )
}
