import { useState } from 'react'
import { platform } from '#web-shared/platform.ts'
import { Icon, ICON_SIZE } from '#web-shared/icons.tsx'
import { ChipLink } from '#web-shared/ui/chip.tsx'

export function ReleaseFilm({
  youtube,
  poster,
  version,
}: {
  poster: string
  youtube: string
  version: string
}) {
  const [
    failed,
    setFailed,
  ] = useState(false)

  if (failed || !/^[\w-]{11}$/.test(youtube)) {
    return null
  }

  return (
    <ChipLink
      href={`https://www.youtube.com/watch?v=${youtube}`}
      aria-label={`Play the film of Othrys ${version}`}
      className="relative block! aspect-video h-auto! w-full overflow-hidden rounded-md! p-0!"
      target={platform() === 'android' ? '_self' : '_blank'}
      rel="noreferrer"
    >
      <img
        src={poster}
        width="1280"
        height="720"
        alt=""
        className="absolute inset-0 h-full w-full object-cover"
        onError={() => setFailed(true)}
      />
      <span className="absolute inset-0 flex items-center justify-center">
        <span className="flex size-12 items-center justify-center rounded-full bg-gold-fill text-gold-ink shadow-menu">
          <Icon name="play" size={ICON_SIZE.brand} />
        </span>
      </span>
    </ChipLink>
  )
}
