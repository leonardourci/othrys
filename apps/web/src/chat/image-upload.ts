import { imageLine } from '#chat/images.ts'
import { pendingImage } from './draft.ts'
import { fittingImage } from './fitting-image.ts'

// Office apps put a picture of copied text next to the text itself; the text wins.
export const pastedImages = ({ clipboardData }: { clipboardData: DataTransfer }) =>
  clipboardData.types.includes('text/plain') ? [] : [...clipboardData.files]

export const isImage = ({ file }: { file: File }) => file.type.startsWith('image/')

// Any image counts here; uploadImage makes one that is too large or in another format fit.
export function checkImages({ files }: { files: File[] }) {
  const images = files.filter(file => isImage({ file }))

  return {
    images,
    failures: images.length < files.length ? ['Only images can be added here.'] : [],
  }
}

// XMLHttpRequest, because fetch reports no upload progress.
export async function uploadImage({
  file,
  progress,
  signal,
}: {
  file: File
  progress?({ fraction }: { fraction: number }): void
  signal?: AbortSignal
}) {
  const image = await fittingImage({ file })
  signal?.throwIfAborted()
  const token = document.querySelector<HTMLMetaElement>('meta[name=othrys-token]')?.content ?? ''
  const failed = `Could not add ${file.name || 'an image'}.`

  return new Promise<string>((
    resolve,
    reject,
  ) => {
    const request = new XMLHttpRequest()
    request.open(
      'POST',
      'attachments',
    )
    request.setRequestHeader(
      'authorization',
      `Bearer ${token}`,
    )
    request.setRequestHeader(
      'content-type',
      image.type,
    )
    request.upload.addEventListener(
      'progress',
      event => {
        if (event.lengthComputable) {
          progress?.({ fraction: event.loaded / event.total })
        }
      },
    )
    request.addEventListener(
      'load',
      () => {
        let body: {
          line?: string
          error?: string
        } = {}

        try {
          body = JSON.parse(request.responseText) as typeof body
        } catch { /* A body that isn't JSON falls through to the generic error below. */ }

        if (request.status >= 200 && request.status < 300 && body.line) {
          resolve(body.line)
        } else {
          reject(new Error(body.error ?? failed))
        }
      },
    )

    for (const ended of [
      'error',
      'abort',
    ]) {
      request.addEventListener(
        ended,
        () => reject(new Error(failed)),
      )
    }

    signal?.addEventListener(
      'abort',
      () => request.abort(),
    )
    request.send(image)
  })
}

// Each image holds its place in the text with a placeholder until its upload ends; one that fails takes
// only its own placeholder out, and every failure so far is told together.
export async function addImages({
  files,
  signal,
  notify,
  place,
  progress,
  settle,
}: {
  files: File[]
  signal?: AbortSignal
  notify({ text }: { text: string }): void
  place({
    paths,
    lines,
  }: {
    paths: string[]
    lines: string[]
  }): void
  progress?({
    path,
    fraction,
  }: {
    path: string
    fraction: number
  }): void
  settle({
    path,
    line,
  }: {
    path: string
    line?: string
  }): void
}) {
  const {
    images,
    failures,
  } = checkImages({ files })

  const failed = ({ failure }: { failure: string }) => {
    failures.push(failure)
    notify({ text: failures.join(' ') })
  }

  if (failures.length) {
    notify({ text: failures.join(' ') })
  }

  if (!images.length) {
    return
  }

  const placed = images.map(file => ({
    file,
    path: pendingImage({ id: crypto.randomUUID() }),
  }))
  place({
    paths: placed.map(({ path }) => path),
    lines: placed.map(({ path }) => imageLine({ path })),
  })

  await Promise.all(placed.map(async ({
    file,
    path,
  }) => {
    const track = ({ fraction }: { fraction: number }) => progress?.({
      path,
      fraction,
    })
    let line: string | undefined
    track({ fraction: 0 })

    try {
      line = await uploadImage({
        file,
        progress: track,
        signal,
      })
    } catch (error) {
      if (!signal?.aborted) {
        failed({ failure: error instanceof Error ? error.message : 'Could not add the image.' })
      }
    }

    settle({
      path,
      line,
    })
  }))
}
