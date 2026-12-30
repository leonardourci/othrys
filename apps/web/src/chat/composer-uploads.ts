import { useEffect, useRef, type RefObject, type Dispatch, type SetStateAction } from 'react'
import { flushSync } from 'react-dom'
import { imagePaths } from '#chat/images.ts'
import { addImages, isImage } from './image-upload.ts'
import { isPendingImage, placeBlock, placeImages, settleImage, withoutPendingImages } from './draft.ts'
import { readTextFiles } from './text-files.ts'
import { selectionRange } from './composer-editable.ts'
import { rewriteSteps, type Snapshot, type UndoHistory } from './composer-history.ts'

// Placeholders whose upload still runs; a field that mounts on the same text keeps them.
const uploadingImages = new Set<string>()

type Write = ({
  text,
  caret,
  anchor,
}: {
  text: string
  caret: number
  anchor?: number
}) => void

export function useComposerUploads({
  current,
  input,
  composingText,
  latestChange,
  history,
  snapshotNow,
  write,
  writeWithoutUndoStep,
  fits = () => true,
  notify,
  setUploads,
}: {
  current: RefObject<string>
  input: RefObject<HTMLDivElement | null>
  composingText: RefObject<boolean>
  latestChange: RefObject<({ text }: { text: string }) => void>
  history: RefObject<UndoHistory>
  snapshotNow(): Snapshot
  write: Write
  writeWithoutUndoStep: Write
  fits?({ text }: { text: string }): boolean
  notify({ text }: { text: string }): void
  setUploads: Dispatch<SetStateAction<Record<string, number>>>
}) {
  // A placeholder lives only while this field's upload runs, so a restored one goes and leaving stops them.
  const uploading = useRef(new AbortController())
  const ownUploads = useRef(new Set<string>())
  const waitingForComposition = useRef<(() => void)[]>([])
  useEffect(
    () => {
      const controller = new AbortController()
      uploading.current = controller
      const restored = current.current
      const pending = imagePaths({ text: restored }).filter(path => isPendingImage({ path }))
      // While any placeholder still uploads, every one stays; leftovers go on a later mount.
      const orphaned = pending.length > 0 && pending.every(path => !uploadingImages.has(path))

      if (orphaned) {
        writeWithoutUndoStep({
          text: withoutPendingImages({ text: restored }),
          caret: snapshotNow().focus,
        })
      }

      // Leaving stops this field's uploads; their placeholders go too, so no draft keeps waiting for them.
      return () => {
        controller.abort()

        if (ownUploads.current.size) {
          latestChange.current({
            text: withoutPendingImages({
              text: current.current,
              paths: ownUploads.current,
            }),
          })
        }
      }
    },
    [],
  )

  const settle = ({
    path,
    line,
  }: {
    path: string
    line?: string
  }) => {
    if (uploading.current.signal.aborted) {
      return
    }

    if (composingText.current) {
      waitingForComposition.current.push(() => settle({
        path,
        line,
      }))

      return
    }

    const settleIn = ({ snapshot }: { snapshot: Snapshot }) => settleImage({
      ...snapshot,
      path,
      line,
    })
    rewriteSteps({
      history: history.current,
      rewrite: settleIn,
    })
    const settled = settleIn({ snapshot: snapshotNow() })

    // Written before the next keystroke or upload reads the draft and caret.
    if (settled) {
      flushSync(() => writeWithoutUndoStep({
        text: settled.text,
        caret: settled.focus,
        anchor: settled.anchor,
      }))
    }
  }

  const caret = () => input.current ? selectionRange({ field: input.current }).end : undefined

  const showProgress = ({
    path,
    fraction,
  }: {
    path: string
    fraction: number
  // eslint-disable-next-line othrys/object-params -- React state setter callback contract.
  }) => setUploads(progress => ({
    ...progress,
    [path]: fraction,
  }))

  // Each image takes its place at the caret at once, so typing goes on while it uploads.
  const attachImages = ({ files }: { files: File[] }) => void addImages({
    files,
    signal: uploading.current.signal,
    notify,
    place: ({
      paths,
      lines,
    }) => {
      for (const path of paths) {
        uploadingImages.add(path)
        ownUploads.current.add(path)
      }

      write(placeImages({
        text: current.current,
        caret: caret(),
        lines,
      }))
      input.current?.focus()
    },
    progress: showProgress,
    settle: ({
      path,
      line,
    }) => {
      settle({
        path,
        line,
      })
      uploadingImages.delete(path)
      ownUploads.current.delete(path)
      // eslint-disable-next-line othrys/object-params -- React state setter callback contract.
      setUploads(progress => Object.fromEntries(Object.entries(progress)
        .filter(([key]) => key !== path)))
    },
  })

  const attachTexts = async ({ files }: { files: File[] }) => {
    const { signal } = uploading.current
    const {
      read,
      failures,
    } = await readTextFiles({ files })

    if (signal.aborted) {
      return
    }

    const blocks: string[] = []
    const withBlocks = ({ added }: { added: string[] }) => placeBlock({
      text: current.current,
      caret: caret(),
      block: added.join('\n\n'),
    })

    for (const {
      name,
      block,
    } of read) {
      const added = [
        ...blocks,
        block,
      ]

      if (fits({ text: withBlocks({ added }).text })) {
        blocks.push(block)
      } else {
        failures.push(`${name} does not fit: this message would exceed the 64 KiB limit.`)
      }
    }

    if (blocks.length) {
      write(withBlocks({ added: blocks }))
      input.current?.focus()
    }

    if (failures.length) {
      notify({ text: failures.join(' ') })
    }
  }

  // The one way files get into a field, whether picked, dropped or pasted.
  const attach = ({ files }: { files: File[] }) => {
    const images = files.filter(file => isImage({ file }))
    const texts = files.filter(file => !isImage({ file }))

    if (images.length) {
      attachImages({ files: images })
    }

    if (texts.length) {
      void attachTexts({ files: texts })
    }
  }

  const settleAfterComposition = () => {
    const waiting = waitingForComposition.current
    waitingForComposition.current = []

    for (const settleWaiting of waiting) {
      settleWaiting()
    }
  }

  return {
    attach,
    settleAfterComposition,
  }
}
