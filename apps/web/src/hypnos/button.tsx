import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { openHypnos } from './open.ts'
import { useHypnos } from './resource.ts'

export function HypnosButton({ titanId }: { titanId?: string }) {
  const {
    supported,
    view,
  } = useHypnos({ titanId: titanId ?? '' })

  if (!titanId || !supported) {
    return null
  }

  const active = view?.available && (view.preview === 'active' || !!view.night && view.preview !== 'inactive')

  return (
    <IconButton
      label="Hypnos"
      icon="hypnos"
      aria-pressed={!!active}
      className={active ? 'text-gold' : ''}
      onClick={() => openHypnos({ titanId })}
    />
  )
}
