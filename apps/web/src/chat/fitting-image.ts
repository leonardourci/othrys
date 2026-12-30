import { MAX_IMAGE_BYTES, imageExtension } from '#chat/images.ts'

// Safari draws at most 16.7 million pixels on a canvas, and Claude refuses an image side over 8,000.
const MAX_PIXELS = 12_000_000
const MAX_SIDE = 8000
const JPEG_QUALITY = 0.85
const SMALLER_STEP = 0.7
const MAX_TRIES = 5

const asJpeg = ({ canvas }: { canvas: HTMLCanvasElement }) => new Promise<Blob | null>(
  resolve => canvas.toBlob(
    resolve,
    'image/jpeg',
    JPEG_QUALITY,
  ),
)

async function smallerJpeg({ file }: { file: File }): Promise<Blob | undefined> {
  const source = URL.createObjectURL(file)
  const canvas = document.createElement('canvas')

  try {
    const image = new Image()
    image.src = source
    await image.decode()
    const {
      naturalWidth: width,
      naturalHeight: height,
    } = image
    let scale = Math.min(
      1,
      MAX_SIDE / Math.max(
        width,
        height,
      ),
      Math.sqrt(MAX_PIXELS / (width * height)),
    )

    for (let tries = 0; tries < MAX_TRIES; tries++) {
      canvas.width = Math.floor(width * scale)
      canvas.height = Math.floor(height * scale)
      const context = canvas.getContext('2d')!
      // JPEG has no transparency; what is see-through would turn black.
      context.fillStyle = 'white'
      context.fillRect(
        0,
        0,
        canvas.width,
        canvas.height,
      )
      context.drawImage(
        image,
        0,
        0,
        canvas.width,
        canvas.height,
      )
      const jpeg = await asJpeg({ canvas })

      if (jpeg && jpeg.size <= MAX_IMAGE_BYTES) {
        return jpeg
      }

      scale *= SMALLER_STEP
    }

    return undefined
  } finally {
    URL.revokeObjectURL(source)
    // Safari keeps a canvas's memory until it is collected, which several photos in a row would exhaust.
    canvas.width = 0
  }
}

let previous: Promise<unknown> = Promise.resolve()

// One picture at a time: several decoded camera photos at once can end the page on a phone.
export function fittingImage({ file }: { file: File }): Promise<Blob> {
  if (imageExtension({ type: file.type }) && file.size <= MAX_IMAGE_BYTES) {
    return Promise.resolve(file)
  }

  const fitted = previous.then(() => smallerJpeg({ file })).catch(() => undefined)
    .then(jpeg => {
      if (!jpeg) {
        throw new Error(`Could not read ${file.name || 'an image'}. Add it as PNG, JPEG, GIF or WebP.`)
      }

      return jpeg
    })
  previous = fitted.catch(() => undefined)

  return fitted
}
