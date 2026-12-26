// Turns the raw films and stills of the scenes into the light files the site ships.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, parse } from 'node:path'
import { promisify } from 'node:util'

const RAW = join(
  import.meta.dirname,
  '../../../apps/.build/site-pictures',
)
const SITE = join(
  import.meta.dirname,
  '../../../apps/site/pictures',
)
const FILM_QUALITY = '29'
const FILM_WIDTHS = {
  computer: 1600,
  phone: 720,
}
const PICTURE_QUALITY = '80'
const PREVIEW_WIDTH = 28
const PREVIEW_QUALITY = '35'
const LIMIT = { timeout: 90_000 }

const run = promisify(execFile)

const encodePicture = ({
  source,
  target,
  width,
}: {
  source: string
  target: string
  width?: number
}) => run(
  'cwebp',
  [
    '-quiet',
    '-q',
    PICTURE_QUALITY,
    '-m',
    '6',
    '-sharp_yuv',
    ...width ? [
      '-resize',
      String(width),
      '0',
    ] : [],
    source,
    '-o',
    target,
  ],
  LIMIT,
)

async function encodeFilm({ name }: { name: string }) {
  const folder = join(
    RAW,
    'films',
    name,
  )
  const width = name.startsWith('phone') ? FILM_WIDTHS.phone : FILM_WIDTHS.computer
  await Promise.all([
    run(
      'ffmpeg',
      [
        '-v',
        'error',
        '-y',
        '-f',
        'concat',
        '-i',
        join(
          folder,
          'frames.txt',
        ),
        '-vf',
        `fps=30,scale=${width}:-2:flags=lanczos:out_color_matrix=bt709:out_range=tv,format=yuv420p`,
        '-color_primaries',
        'bt709',
        '-color_trc',
        'bt709',
        '-colorspace',
        'bt709',
        '-c:v',
        'libx264',
        '-preset',
        'slow',
        '-tune',
        'animation',
        '-crf',
        FILM_QUALITY,
        '-movflags',
        '+faststart',
        '-an',
        join(
          SITE,
          `film-${name}.mp4`,
        ),
      ],
      LIMIT,
    ),
    // The first frame stands where the film will play, so nothing changes when it starts.
    encodePicture({
      source: join(
        folder,
        '0000.png',
      ),
      target: join(
        SITE,
        `film-${name}.webp`,
      ),
      width,
    }),
  ])
}

for (const tool of [
  'ffmpeg',
  'cwebp',
]) {
  await run(
    tool,
    ['-version'],
    LIMIT,
  ).catch(() => {
    console.error(`${tool} is missing: brew install ffmpeg webp`)
    process.exit(1)
  })
}

const filesIn = ({ folder }: { folder: string }) => existsSync(folder) ? readdirSync(folder) : []
const films = filesIn({
  folder: join(
    RAW,
    'films',
  ),
})
const stills = filesIn({
  folder: join(
    RAW,
    'stills',
  ),
}).filter(file => file.endsWith('.png'))
mkdirSync(
  SITE,
  { recursive: true },
)
await Promise.all([
  ...films.map(name => encodeFilm({ name })),
  ...stills.map(file => encodePicture({
    source: join(
      RAW,
      'stills',
      file,
    ),
    target: join(
      SITE,
      `${parse(file).name}.webp`,
    ),
  })),
])

// The page carries these few bytes itself, so a picture that still loads shows its colors instead of an empty frame.
const pictures = readdirSync(SITE).filter(file => file.endsWith('.webp'))
  .sort()
const previews = await Promise.all(pictures.map(async file => {
  const preview = join(
    RAW,
    `preview-${file}`,
  )
  await run(
    'cwebp',
    [
      '-quiet',
      '-q',
      PREVIEW_QUALITY,
      '-resize',
      String(PREVIEW_WIDTH),
      '0',
      join(
        SITE,
        file,
      ),
      '-o',
      preview,
    ],
    LIMIT,
  )

  return [
    file,
    readFileSync(
      preview,
      'base64',
    ),
  ]
}))
writeFileSync(
  join(
    SITE,
    'previews.json',
  ),
  `${JSON.stringify(
    Object.fromEntries(previews),
    null,
    2,
  )}\n`,
)
console.log(`Encoded ${films.length} films and ${stills.length} pictures into apps/site/pictures`)
