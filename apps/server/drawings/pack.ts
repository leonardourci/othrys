import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { runProcess } from '#core/run-process.ts'
import { TitanError } from '#store/errors.ts'

const LAVISH = 'lavish-axi'
const LAVISH_ERROR = /^error: "?(.+?)"?$/m
const SCRIPT_TEXT = /(<script\b[^>]*>)([\s\S]*?)<\/script>/gi
const NAMED_FILE = /["'`]([^"'`\s]+\.(?:png|jpe?g|gif|webp|avif|svg|woff2?|mp4|webm|mp3|json))["'`]/gi
const LOADED_BY_TAG = /<(?:script|img|source|video|audio|iframe|embed|link)\b[^>]*?\s(?:src|href|poster)\s*=\s*["']?([^"'\s>]+)/gi
const LOADED_BY_STYLE = /(?:url\(\s*|@import\s+)["']?([^"')\s;]+)/gi
const INSIDE_THE_PAGE = /^(?:data:|blob:|about:|#)/i

// Lavish packs what the markup loads, not a file that only a script names.
function filesNamedInScripts({
  html,
  page,
}: {
  html: string
  page: string
}): string[] {
  const scripts = [...html.matchAll(SCRIPT_TEXT)].map(([
    , , text,
  ]) => text).join('\n')

  return [...scripts.matchAll(NAMED_FILE)]
    .map(([
      , file,
    ]) => file!)
    .filter(file => existsSync(resolve(
      dirname(page),
      file,
    )))
}

export function missingFrom({
  html,
  page,
}: {
  html: string
  page: string
}): string[] {
  const markup = html.replace(
    SCRIPT_TEXT,
    '$1',
  )
  const loaded = [
    ...markup.matchAll(LOADED_BY_TAG),
    ...markup.matchAll(LOADED_BY_STYLE),
  ].map(([
    , address,
  ]) => address!)

  return [
    ...new Set([
      ...loaded.filter(address => !INSIDE_THE_PAGE.test(address)),
      ...filesNamedInScripts({
        html,
        page,
      }),
    ]),
  ]
}

export async function packPage({ page }: { page: string }): Promise<string> {
  const folder = mkdtempSync(join(
    tmpdir(),
    'drawing-',
  ))
  const packed = join(
    folder,
    'page.html',
  )

  try {
    const {
      status,
      stdout,
      error,
    } = await runProcess({
      command: LAVISH,
      args: [
        'export',
        page,
        '--out',
        packed,
      ],
    })

    if (error?.code === 'ENOENT') {
      throw new TitanError({
        message: `${LAVISH} is not installed`,
        code: 'NOT_FOUND',
        help: [`Run \`npm install -g ${LAVISH}\` and show the drawing again`],
      })
    }

    if (status !== 0) {
      const reason = LAVISH_ERROR.exec(stdout)?.[1] ?? 'it gave no reason'

      throw new TitanError({
        message: `${LAVISH} could not pack ${page}: ${reason}`,
        code: 'VALIDATION_ERROR',
        field: 'page',
      })
    }

    return readFileSync(
      packed,
      'utf8',
    )
  } finally {
    rmSync(
      folder,
      {
        recursive: true,
        force: true,
      },
    )
  }
}
