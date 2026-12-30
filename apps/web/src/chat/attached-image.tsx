import { disclosureValue } from '#web-shared/ui/disclosure.ts'
import { modalHost } from '#web-shared/ui/modal-host.ts'
import { Tooltip } from '#web-shared/ui/tooltip.tsx'
import { memo, useContext, useEffect, useEffectEvent, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ATTACHMENT_NAME, imageLine, imageType } from '#chat/images.ts'
import { pictureRoute } from './chat-pictures.ts'
import { DocumentPlaceContext, documentFile, isInDocuments } from './document-place.ts'
import { homeFileSource } from './home-file-source.ts'
import { ImageViewport } from './image-viewport.tsx'
import { AttachmentCard } from './attachment-card.tsx'
import { Dialog } from '#web-shared/ui/dialog.tsx'
import { CopyButton } from '#web-shared/ui/copy-button.tsx'
import { writeClipboard } from '#web-shared/clipboard.ts'
import { ICON_SIZE, Icon } from '#web-shared/icons.tsx'

const SHOW_IMAGE = 'Show image'

function attachmentSource({ path }: { path: string }) {
  const served = /\/titans\/([a-z0-9][a-z0-9._-]{0,63})\/(attachments\/[^/]+|copies\/.+)$/.exec(path)
  const token = document.querySelector<HTMLMetaElement>('meta[name=othrys-token]')?.content

  const besideDocument = isInDocuments({ file: path }) && imageType({ path })
  const inHome = besideDocument ? path : pictureRoute({ path })

  if (token && inHome) {
    return homeFileSource({ route: inHome })
  }

  const route = served?.[2]
  const stored = route?.startsWith('attachments/') && ATTACHMENT_NAME.test(route.slice('attachments/'.length))
  const copied = route?.startsWith('copies/') && imageType({ path: route })
    && !route.split('/').some(part => part === '.' || part === '..')

  // Cached chat can render while navigation still has the previous Titan's base URL.
  return token && route && (stored || copied)
    ? `/titan/${encodeURIComponent(served[1]!)}/${route.split('/').map(encodeURIComponent)
      .join('/')}?token=${encodeURIComponent(token)}`
    : undefined
}

// Every clipboard takes PNG, so another format is redrawn as PNG; an animated GIF keeps its first frame.
async function asPng({ blob }: { blob: Blob }) {
  if (blob.type === 'image/png') {
    return blob
  }

  const bitmap = await createImageBitmap(blob)
  const canvas = new OffscreenCanvas(
    bitmap.width,
    bitmap.height,
  )
  canvas.getContext('2d')?.drawImage(
    bitmap,
    0,
    0,
  )

  return canvas.convertToBlob({ type: 'image/png' })
}

async function pngOf({ src }: { src: string }) {
  const response = await fetch(src)

  return asPng({ blob: await response.blob() })
}

const copyImage = ({ src }: { src: string }) => writeClipboard({
  content: pngOf({ src }),
  type: 'image/png',
})

// An image already on the page, as PNG data a copied selection can embed; nothing loads it for the copy.
export function shownImageData({ path }: { path: string }) {
  const src = attachmentSource({ path })
  const shown = [...document.images].find(image => image.getAttribute('src') === src && image.complete
    && image.naturalWidth > 0)

  if (!shown) {
    return undefined
  }

  const canvas = document.createElement('canvas')
  canvas.width = shown.naturalWidth
  canvas.height = shown.naturalHeight
  canvas.getContext('2d')?.drawImage(
    shown,
    0,
    0,
  )

  return canvas.toDataURL('image/png')
}

// The viewer is portaled out so the conversation's caret host never edits it.
export function ImageViewer({
  path,
  src = attachmentSource({ path }),
  label,
  opener,
  close,
}: {
  path: string
  src?: string
  label: string
  opener?: HTMLElement
  close(): void
}) {
  const [portalTarget] = useState(() => modalHost({ from: opener ?? document.activeElement }))
  const marker = useId()
  const effectAttached = useRef(false)
  const backRequested = useRef(false)
  const onBack = useEffectEvent(close)

  useEffect(
    () => {
      effectAttached.current = true

      if (history.state?.imageViewer !== marker) {
        history.pushState(
          {
            ...history.state,
            imageViewer: marker,
          },
          '',
        )
      }

      const back = () => {
        if (history.state?.imageViewer !== marker) {
          onBack()
        }
      }

      addEventListener(
        'popstate',
        back,
      )

      return () => {
        removeEventListener(
          'popstate',
          back,
        )

        effectAttached.current = false
        // Strict Mode reattaches effects before this unmount cleanup reaches the browser history.
        queueMicrotask(() => {
          const ownsHistoryEntry = history.state?.imageViewer === marker

          if (ownsHistoryEntry && !effectAttached.current && !backRequested.current) {
            history.back()
          }
        })
      }
    },
    [marker],
  )

  const closeViewer = () => {
    if (history.state?.imageViewer === marker) {
      if (!backRequested.current) {
        backRequested.current = true
        history.back()
      }
    } else {
      close()
    }
  }

  return createPortal(
    <Dialog
      presentation="popover"
      opener={opener}
      title={label}
      className="image-viewer h-image-viewer-height max-h-none! w-image-viewer! max-w-none! overflow-hidden [&_.dialog-head>h2]:min-w-0 [&_.dialog-head>h2]:truncate [&>.dialog-head]:shrink-0"
      actions={src && <CopyButton label="Copy image" write={() => copyImage({ src })} />}
      close={closeViewer}
    >
      {src ? <ImageViewport src={src} label={label} /> : <p className="muted">{imageLine({ path })}</p>}
    </Dialog>,
    portalTarget,
  )
}

// The icon holds the slot until the thumbnail has arrived, so a slow download never leaves it blank.
export const ImageThumb = memo(function ImageThumb({ path }: { path: string }) {
  const [
    failed,
    setFailed,
  ] = useState(false)
  const [
    loaded,
    setLoaded,
  ] = useState(false)
  const src = attachmentSource({ path })

  if (!src || failed) {
    return <Icon name="image" size={ICON_SIZE.inline} />
  }

  return (
    <>
      {!loaded && <Icon name="image" size={ICON_SIZE.inline} />}
      <img
        src={src}
        alt=""
        decoding="async"
        data-loading={!loaded || undefined}
        onLoad={() => setLoaded(true)}
        onError={() => setFailed(true)}
      />
    </>
  )
})

export function ImageChip({
  path,
  label,
  reference = false,
}: {
  path: string
  label: string
  reference?: boolean
}) {
  const [
    viewer,
    setViewer,
  ] = useState<{ opener?: HTMLElement }>()
  const chip = useRef<HTMLSpanElement>(null)

  const openViewer = () => {
    const opener = chip.current?.querySelector<HTMLElement>('button')
    setViewer(disclosureValue({
      current: viewer,
      opened: { opener: opener ?? undefined },
      closed: undefined,
      same: ({
        current,
        opened,
      }) => current?.opener === opened?.opener,
    }))
  }

  return (
    <>
      <span ref={chip} className="contents">
        <AttachmentCard
          slot={<ImageThumb key={path} path={path} />}
          label={label}
          title={SHOW_IMAGE}
          tone={reference ? 'reference' : undefined}
          open={openViewer}
        />
      </span>
      {viewer && (
        <ImageViewer
          path={path}
          label={label}
          opener={viewer.opener}
          close={() => setViewer(undefined)}
        />
      )}
    </>
  )
}

// A Markdown image Othrys can serve shows as the image chip; any other source is named, never loaded.
export function MessageImage({
  src,
  alt,
  title,
}: {
  src: string
  alt: string
  title?: string
}) {
  const label = alt || 'Image'
  const place = useContext(DocumentPlaceContext)
  const path = documentFile({
    place,
    href: src,
  }) ?? src

  if (!attachmentSource({ path })) {
    return (
      <Tooltip asChild content={title}>
        <span className="message-image-fallback inline text-meta text-muted">Image unavailable: {label}</span>
      </Tooltip>
    )
  }

  return <ImageChip path={path} label={label} />
}
