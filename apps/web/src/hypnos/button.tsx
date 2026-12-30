import { activateDisclosure } from '#web-shared/ui/disclosure.ts'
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
      onClick={() => view.enabled ? view.open() : activateDisclosure({
        open: view.rulesTitan === view.titanId,
        show: () => view.openRules({ titanId: view.titanId }),
        hide: view.closeRules,
      })}
    />
  )
}
