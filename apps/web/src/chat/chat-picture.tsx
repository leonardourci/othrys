import { disclosureValue } from '#web-shared/ui/disclosure.ts'
import { useContext, useEffect, useRef, useState } from 'react'
import { Button } from '#web-shared/ui/controls.tsx'
import { ImageViewer } from './attached-image.tsx'
import type { Picture } from './chat-pictures.ts'
import { ChatConnectedContext, SECOND_LOOK_MS, type ChatPlace } from './home-route.ts'
import { homeFileSource } from './home-file-source.ts'
import { Sourced } from './sourced.tsx'

const missing = new Set<string>()
const changes = new EventTarget()

const tell = () => changes.dispatchEvent(new Event('change'))

function setMissing({ src }: { src: string }) {
  missing.add(src)
  tell()
}

function useMissing({ src }: { src: string }) {
  const [
    isMissing,
    setIsMissing,
  ] = useState(() => missing.has(src))

  useEffect(
    () => {
      const update = () => setIsMissing(missing.has(src))
      update()
      changes.addEventListener(
        'change',
        update,
      )

      return () => changes.removeEventListener(
        'change',
        update,
      )
    },
    [src],
  )

  return isMissing
}

function lookAgain({ src }: { src: string }) {
  const image = new Image()

  image.onload = () => {
    missing.delete(src)
    tell()
  }

  image.src = src
}

function MissingPicture({
  src,
  source,
}: {
  src: string
  source: string
}) {
  const text = useRef<HTMLSpanElement>(null)
  const connected = useContext(ChatConnectedContext)

  useEffect(
    () => {
      const timer = setTimeout(
        () => lookAgain({ src }),
        SECOND_LOOK_MS,
      )

      return () => clearTimeout(timer)
    },
    [src],
  )

  useEffect(
    () => {
      if (!connected || !text.current) {
        return
      }

      const observer = new IntersectionObserver(([entry]) => {
        if (entry?.isIntersecting) {
          lookAgain({ src })
        }
      })
      observer.observe(text.current)

      return () => observer.disconnect()
    },
    [
      connected,
      src,
    ],
  )

  return <span ref={text}>{source}</span>
}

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
  const src = sourceOf({
    picture,
    place,
  })

  if (useMissing({ src })) {
    return <MissingPicture src={src} source={picture.source} />
  }

  return <Sourced markdown={picture.source}>{picture.label}</Sourced>
}

function ShownPicture({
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
  const [
    loaded,
    setLoaded,
  ] = useState(false)
  const src = sourceOf({
    picture,
    place,
  })
  const isMissing = useMissing({ src })

  if (isMissing) {
    return alone && <MissingPicture src={src} source={picture.source} />
  }

  const shown = (
    <Button
      className={`chat-picture max-w-full items-start border-0 p-0 ${loaded ? '' : 'invisible'}`}
      aria-label={picture.label}
      onClick={event => setOpener(disclosureValue({
        current: opener,
        opened: event.currentTarget,
        closed: undefined,
      }))}
    >
      <img
        src={src}
        alt=""
        loading="lazy"
        decoding="async"
        className="max-h-(--picture-height) max-w-full rounded-md border border-line"
        onLoad={() => setLoaded(true)}
        onError={() => setMissing({ src })}
      />
    </Button>
  )

  return (
    <>
      <span
        className="chat-picture-place flex items-start rounded-md data-loading:bg-raised"
        data-loading={!loaded || undefined}
      >
        {alone ? <Sourced markdown={picture.source}>{shown}</Sourced> : shown}
      </span>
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
    <span className={`chat-pictures grid justify-start gap-2 empty:hidden ${alone ? '' : 'my-(--block-gap)'}`}>
      {pictures.map(picture => (
        <ShownPicture
          key={picture.route}
          picture={picture}
          place={place}
          alone={alone}
        />
      ))}
    </span>
  )
}
