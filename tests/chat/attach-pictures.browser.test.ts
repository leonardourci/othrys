// Runs for: apps/server/chat, apps/web/src/chat
// Holds: Titan's chat and a card's chat take several camera-sized pictures at once, picked in WebKit at iPhone size, picked and pasted in Chromium at phone size, and dropped in desktop Chrome: each one over the size limit is made smaller and stands as it was taken, a picture that cannot be read is named and leaves the others and the typed text, and the message reaches the agent with every picture. The same pictures pasted over a passage all land in its comment. A text file that cannot be read, or no longer fits the message, is named and leaves the others, picked or dropped.
import { statSync } from 'node:fs'
import { basename } from 'node:path'
import type { Locator, Page } from 'playwright-core'
import { beforeAll, expect, test } from 'vitest'
import { MAX_IMAGE_BYTES, imagePaths } from '#chat/images.ts'
import { MAX_MESSAGE_BYTES } from '#connection/server-protocol.ts'
import { openTitan } from '../setup/browser/page.ts'
import { startOthrys, until, type Othrys } from '../setup/othrys.ts'

const PHONE = {
  width: 390,
  height: 844,
}
const CAMERA = {
  width: 4032,
  height: 3024,
}
const TYPED = 'Look at these'
// The Exif block of a photo taken upright: a phone saves it lying on its side and says to turn it.
const TURNED = Buffer.from(
  'ffe100224578696600004d4d002a00000008000101120003000000010006000000000000',
  'hex',
)
const JPEG_START = 2

let othrys: Othrys

beforeAll(async () => {
  othrys = await startOthrys()
})

// A repeated tile of noise, so the picture is as heavy as a detailed photo.
async function cameraPicture({ page }: { page: Page }) {
  const drawn = await page.evaluate(
    ({
      width,
      height,
    }) => {
      const tile = new OffscreenCanvas(
        128,
        128,
      )
      const noise = new ImageData(
        tile.width,
        tile.height,
      )
      crypto.getRandomValues(noise.data)

      for (let index = 0; index < noise.data.length; index++) {
        noise.data[index] = index % 4 === 3 ? 255 : 96 + noise.data[index]! / 4
      }

      tile.getContext('2d')!.putImageData(
        noise,
        0,
        0,
      )
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const context = canvas.getContext('2d')!
      context.fillStyle = context.createPattern(
        tile,
        'repeat',
      )!
      context.fillRect(
        0,
        0,
        width,
        height,
      )

      return canvas.toDataURL(
        'image/jpeg',
        0.95,
      ).split(',')[1]!
    },
    CAMERA,
  )
  const jpeg = Buffer.from(
    drawn,
    'base64',
  )

  return Buffer.concat([
    jpeg.subarray(
      0,
      JPEG_START,
    ),
    TURNED,
    jpeg.subarray(JPEG_START),
  ])
}

interface Attachment {
  name: string
  mimeType: string
  buffer: Buffer
}

const pick = ({
  within,
  files,
}: {
  within: Locator
  files: Attachment[]
}) => within.locator('input[type=file][aria-label="Insert files or images"]').setInputFiles(files)

const hand = ({
  target,
  way,
  files,
}: {
  target: Locator
  way: 'drop' | 'paste'
  files: Attachment[]
}) => target.evaluate(
  (
    element,
    {
      way,
      files,
    },
  ) => {
    const data = new DataTransfer()

    for (const {
      name,
      type,
      base64,
    } of files) {
      data.items.add(new File(
        [
          Uint8Array.from(
            atob(base64),
            character => character.charCodeAt(0),
          ),
        ],
        name,
        { type },
      ))
    }

    const event = {
      bubbles: true,
      cancelable: true,
    }
    element.dispatchEvent(way === 'drop' ? new DragEvent(
      'drop',
      {
        ...event,
        dataTransfer: data,
      },
    ) : new ClipboardEvent(
      'paste',
      {
        ...event,
        clipboardData: data,
      },
    ))
  },
  {
    way,
    files: files.map(({
      name,
      mimeType,
      buffer,
    }) => ({
      name,
      type: mimeType,
      base64: buffer.toString('base64'),
    })),
  },
)

const photos = ({ camera }: { camera: Buffer }): Attachment[] => [
  {
    name: 'IMG_1.jpeg',
    mimeType: 'image/jpeg',
    buffer: camera,
  },
  {
    name: 'IMG_2.heic',
    mimeType: 'image/heic',
    buffer: Buffer.from('not a picture'),
  },
  {
    name: 'IMG_3.jpeg',
    mimeType: 'image/jpeg',
    buffer: camera,
  },
  {
    name: 'IMG_4.jpeg',
    mimeType: 'image/jpeg',
    buffer: camera,
  },
]

const threeUploaded = async ({ field }: { field: Locator }) => {
  const sources = await attached({ field })

  return sources.length === 3 && !sources.some(source => source.includes('/pending-image/'))
}

const attached = ({ field }: { field: Locator }) => field.evaluate(
  element => [...element.querySelectorAll<HTMLElement>('[data-source^="[image: "]')]
    .map(chip => chip.dataset.source!),
)

const shapeOf = ({
  page,
  path,
}: {
  page: Page
  path: string
}) => page.evaluate(
  async name => {
    const token = document.querySelector<HTMLMetaElement>('meta[name=othrys-token]')!.content
    const image = new Image()
    image.src = `attachments/${name}?token=${encodeURIComponent(token)}`
    await image.decode()

    return image.naturalWidth / image.naturalHeight
  },
  basename(path),
)

for (const {
  chat,
  engine,
  touch,
  way,
} of [
    {
      chat: 'Titan',
      engine: 'webkit',
      touch: true,
      way: 'pick',
    },
    {
      chat: 'card',
      engine: 'webkit',
      touch: true,
      way: 'pick',
    },
    {
      chat: 'Titan',
      engine: 'chromium',
      touch: true,
      way: 'pick',
    },
    {
      chat: 'card',
      engine: 'chromium',
      touch: true,
      way: 'paste',
    },
    {
      chat: 'card',
      engine: 'chrome',
      touch: false,
      way: 'drop',
    },
  ] as const) {
  test(
    `${engine} ${touch ? 'phone' : 'desktop'}: the ${chat} chat sends several camera pictures after one ${way}`,
    async () => {
      const titan = await othrys.titan()
      const agent = chat === 'Titan'
        ? await titan.chat({ text: 'Hello' })
        : (await titan.startTask({ key: 'album' })).worker
      const page = await openTitan({
        port: othrys.port(),
        titanId: titan.id,
        engine,
        viewport: touch ? PHONE : undefined,
        touch,
      })
      let within = page.locator(`[data-titan-workspace="${titan.id}"] .titan-chat`)

      if (chat === 'card') {
        const { id } = await titan.task({ key: 'album' })
        await page.locator(`[data-column] [data-card="${id}"]`).click()
        within = page.locator(`[data-floating-card="${id}"]`)

        if (touch) {
          await within.getByRole(
            'tab',
            {
              name: 'Chat',
              exact: true,
            },
          ).tap()
        }
      }

      const field = within.getByRole(
        'textbox',
        {
          name: chat === 'Titan' ? 'Reply to Titan' : 'Message worker',
          exact: true,
        },
      )
      await field.fill(TYPED)
      const camera = await cameraPicture({ page })
      expect(camera.byteLength).toBeGreaterThan(MAX_IMAGE_BYTES)
      const files = photos({ camera })
      await (way === 'pick' ? pick({
        within,
        files,
      }) : hand({
        target: field,
        way,
        files,
      }))
      await Promise.all([
        until({
          what: 'three uploaded pictures and none waiting',
          check: () => threeUploaded({ field }),
        }),
        page.getByText('Could not read IMG_2.heic.').waitFor(),
      ])
      expect(await field.innerText()).toContain(TYPED)

      const paths = imagePaths({ text: (await attached({ field })).join(' ') })
      expect(new Set(paths).size).toBe(3)

      for (const path of paths) {
        expect(statSync(path).size).toBeLessThanOrEqual(MAX_IMAGE_BYTES)
        expect(await shapeOf({
          page,
          path,
        })).toBeCloseTo(
          CAMERA.height / CAMERA.width,
          2,
        )
      }

      await within.getByRole(
        'button',
        {
          name: chat === 'Titan' ? 'Send reply' : 'Send to worker',
          exact: true,
        },
      ).click()
      await until({
        what: 'the message with its three pictures',
        check: () => agent.received.some(text => text.includes(TYPED)
          && paths.every(path => text.includes(path))),
      })
    },
  )
}

test(
  'camera pictures pasted over a passage all land in its comment, without the one that cannot be read',
  async () => {
    const titan = await othrys.titan()
    othrys.claude.plan({
      titan: titan.id,
      text: 'Describe the garden',
      reply: 'The garden has a shed',
    })
    await titan.chat({ text: 'Describe the garden' })
    const page = await openTitan({
      port: othrys.port(),
      titanId: titan.id,
    })
    const passage = page.locator(`[data-titan-workspace="${titan.id}"] .titan-chat`)
      .getByText(
        'The garden has a shed',
        { exact: true },
      )
    await passage.selectText()
    await hand({
      target: passage,
      way: 'paste',
      files: photos({ camera: await cameraPicture({ page }) }),
    })
    const comment = page.locator('[data-comment-id] .composer-text')
    await Promise.all([
      until({
        what: 'three uploaded pictures in the comment',
        check: () => threeUploaded({ field: comment }),
      }),
      page.getByText('Could not read IMG_2.heic.').waitFor(),
    ])
  },
)

for (const way of [
  'pick',
  'drop',
] as const) {
  test(
    `after one ${way}, text files that cannot be read or do not fit are named and leave the others`,
    async () => {
      const titan = await othrys.titan()
      const page = await openTitan({
        port: othrys.port(),
        titanId: titan.id,
      })
      const within = page.locator(`[data-titan-workspace="${titan.id}"] .titan-chat`)
      const field = within.locator('.composer-text')
      const half = Buffer.from('a'.repeat(MAX_MESSAGE_BYTES / 2))
      const files = [
        {
          name: 'binary.dat',
          mimeType: 'application/octet-stream',
          buffer: Buffer.from([0]),
        },
        {
          name: 'half.txt',
          mimeType: 'text/plain',
          buffer: half,
        },
        {
          name: 'other-half.txt',
          mimeType: 'text/plain',
          buffer: half,
        },
        {
          name: 'notes.txt',
          mimeType: 'text/plain',
          buffer: Buffer.from('Buy apples'),
        },
      ]
      await field.fill(TYPED)
      await (way === 'pick' ? pick({
        within,
        files,
      }) : hand({
        target: field,
        way,
        files,
      }))
      await page.getByText(/binary\.dat is not a UTF-8 text file\. other-half\.txt does not fit/).waitFor()
      expect(await field.innerText()).toContain(TYPED)

      for (const name of [
        'half.txt',
        'notes.txt',
      ]) {
        await field.locator(`[data-source^="File: ${name}"]`).waitFor()
      }

      expect(await field.locator('[data-source^="File: "]').count()).toBe(2)
    },
  )
}
