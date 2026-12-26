// The picture a shared link shows: the top of the built page, once in each language.
import { execFileSync } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const SITE = join(
  import.meta.dirname,
  '../../../apps/site',
)
const ORIGIN = 'http://site'
const SIZE = {
  width: 1200,
  height: 630,
}
const BUILD_LIMIT_MS = 30_000
const PAGES = {
  'en': '/',
  'pt-BR': '/pt/',
}
const ONLY_THE_OPENING = `
  .top nav, .language, .star, .actions, .film-control, .skip, .beside { display: none !important; }
  .lead { margin-bottom: .75rem; }
  .top { padding-block: 1.6rem 0; }
  .hero { padding-top: 1.4rem; }
  .mountain { padding-top: 5.5rem; }
`

const build = () => execFileSync(
  process.execPath,
  [
    join(
      SITE,
      'build.ts',
    ),
  ],
  {
    stdio: 'ignore',
    timeout: BUILD_LIMIT_MS,
  },
)
const pictureOf = ({ language }: { language: string }) => join(
  SITE,
  'pictures',
  `share-${language}.png`,
)

// The page names its share picture, so the first build needs one to stand there.
for (const language of Object.keys(PAGES)) {
  if (!existsSync(pictureOf({ language }))) {
    writeFileSync(
      pictureOf({ language }),
      Buffer.alloc(24),
    )
  }
}

build()
const browser = await chromium.launch({ headless: true })

try {
  await Promise.all(Object.entries(PAGES).map(async ([
    language,
    path,
  ]) => {
    const page = await browser.newPage({
      viewport: SIZE,
      reducedMotion: 'reduce',
      colorScheme: 'light',
    })
    await page.route(
      `${ORIGIN}/**`,
      route => {
        const { pathname } = new URL(route.request().url())
        const file = join(
          SITE,
          'dist',
          pathname.endsWith('/') ? `${pathname}index.html` : pathname,
        )

        return existsSync(file) ? route.fulfill({ path: file }) : route.fulfill({ status: 404 })
      },
    )
    await page.goto(ORIGIN + path)
    await page.evaluate(
      css => {
        const style = document.createElement('style')
        style.textContent = css
        document.head.append(style)
      },
      ONLY_THE_OPENING,
    )
    await page.evaluate(() => document.fonts.ready.then(() => undefined))
    await page.screenshot({ path: pictureOf({ language }) })
  }))
} finally {
  await browser.close()
}

build()
console.log(`Made ${Object.keys(PAGES).length} share pictures into apps/site/pictures`)
