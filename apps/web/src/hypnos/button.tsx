import { IconButton } from '#web-shared/ui/icon-button.tsx'
import { openHypnos, openMorning } from './open.ts'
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

  const unread = view?.available && !active ? view.unopenedNight : null

  return (
    <span className="relative inline-flex">
      <IconButton
        label="Hypnos"
        icon={unread ? 'hypnos-morning' : 'hypnos'}
        data-state={unread ? 'unread' : 'night'}
        aria-pressed={!!active}
        className={active ? 'text-gold' : ''}
        onClick={() => unread ? openMorning({
          titanId,
          nightId: unread,
        }) : openHypnos({ titanId })}
      />
      {unread && <span className="pointer-events-none absolute top-1 right-1 size-2 rounded-full bg-gold-fill" aria-hidden="true" />}
    </span>
  )
}
