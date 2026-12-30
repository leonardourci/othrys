import { MAX_IMAGE_BYTES, imageExtension } from '#chat/images.ts'

const MAX_CANVAS_PIXELS = 12_000_000
const MAX_AGENT_IMAGE_SIDE = 8000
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

const releaseCanvasMemory = ({ canvas }: { canvas: HTMLCanvasElement }) => {
  canvas.width = 0
}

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
      MAX_AGENT_IMAGE_SIDE / Math.max(
        width,
        height,
      ),
      Math.sqrt(MAX_CANVAS_PIXELS / (width * height)),
    )

    for (let tries = 0; tries < MAX_TRIES; tries++) {
      canvas.width = Math.floor(width * scale)
      canvas.height = Math.floor(height * scale)
      const context = canvas.getContext('2d')!
      const backgroundForTransparency = 'white'
      context.fillStyle = backgroundForTransparency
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
    releaseCanvasMemory({ canvas })
  }
}

let lastConversion: Promise<unknown> = Promise.resolve()

export function fittingImage({ file }: { file: File }): Promise<Blob> {
  if (imageExtension({ type: file.type }) && file.size <= MAX_IMAGE_BYTES) {
    return Promise.resolve(file)
  }

  const fitted = lastConversion.then(() => smallerJpeg({ file })).catch(() => undefined)
    .then(jpeg => {
      if (!jpeg) {
        throw new Error(`Could not read ${file.name || 'an image'}. Add it as PNG, JPEG, GIF or WebP.`)
      }

      return jpeg
    })
  lastConversion = fitted.catch(() => undefined)

  return fitted
}
