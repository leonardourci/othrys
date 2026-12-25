import { useState, useSyncExternalStore } from 'react'
import { Button } from '#web-shared/ui/controls.tsx'
import { ImageViewer } from './attached-image.tsx'
import type { ChatPlace, Picture } from './chat-pictures.ts'
import { homeFileSource } from './home-file-source.ts'
import { Sourced } from './sourced.tsx'

const missing = new Set<string>()
const listeners = new Set<() => void>()

// eslint-disable-next-line othrys/object-params -- React owns the subscribe signature.
const subscribe = (listener: () => void) => {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

function setMissing({ src }: { src: string }) {
  missing.add(src)
  listeners.forEach(listener => listener())
}

const useMissing = ({ src }: { src: string }) => useSyncExternalStore(
  subscribe,
  () => missing.has(src),
)

const sourceOf = ({
  picture,
  place,
}: {
  picture: Picture
  place: ChatPlace
}) => homeFileSource({
  route: picture.route,
  titanId: place.titanId,
})

export function PictureName({
  picture,
  place,
}: {
  picture: Picture
  place: ChatPlace
}) {
  const isMissing = useMissing({
    src: sourceOf({
      picture,
      place,
    }),
  })

  return isMissing ? picture.source : <Sourced markdown={picture.source}>{picture.label}</Sourced>
}

function PictureFrame({
  picture,
  place,
  alone,
}: {
  picture: Picture
  place: ChatPlace
  alone: boolean
}) {
  const [
    opener,
    setOpener,
  ] = useState<HTMLElement>()
  const src = sourceOf({
    picture,
    place,
  })
  const isMissing = useMissing({ src })

  if (isMissing) {
    return alone && <span>{picture.source}</span>
  }

  const frame = (
    <Button
      className="chat-picture aspect-picture max-h-picture w-full overflow-hidden border-line bg-raised p-0"
      aria-label={picture.label}
      onClick={event => setOpener(event.currentTarget)}
    >
      <img
        src={src}
        alt=""
        loading="lazy"
        decoding="async"
        className="size-full object-contain"
        onError={() => setMissing({ src })}
      />
    </Button>
  )

  return (
    <>
      {alone ? <Sourced markdown={picture.source}>{frame}</Sourced> : frame}
      {opener && (
        <ImageViewer
          src={src}
          path={picture.source}
          label={picture.label}
          opener={opener}
          close={() => setOpener(undefined)}
        />
      )}
    </>
  )
}

// Alone, a picture stands for its path; under a sentence, the sentence still names it.
export function PictureRow({
  pictures,
  place,
  alone,
}: {
  pictures: Picture[]
  place: ChatPlace
  alone: boolean
}) {
  return (
    <span className={`chat-pictures grid grid-cols-pictures gap-2 empty:hidden ${alone ? '' : 'my-(--block-gap)'}`}>
      {pictures.map(picture => (
        <PictureFrame
          key={picture.route}
          picture={picture}
          place={place}
          alone={alone}
        />
      ))}
    </span>
  )
}
