import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { findProgram } from '#app/find-program.ts'
import { runProcess } from '#app/run-process.ts'
import { doctypeOf } from './page-html.ts'
import { IN_THE_PAGE } from './frame.ts'
import { NO_NETWORK } from './serve.ts'

const TIMEOUT_MS = 10_000
const RESULT = /<title>(true|false)<\/title>/
const PLAYWRIGHT_BROWSERS = [
  'Library/Caches/ms-playwright',
  '.cache/ms-playwright',
]
const HEADLESS_SHELL = 'chromium_headless_shell-'
const PROGRAM = 'chrome-headless-shell'

// KEEP: The browser's clock runs ahead while nothing happens, so a page that draws itself late gets its two seconds without anybody waiting for them.
const LOOK = `<script>addEventListener('load', () => setTimeout(() => {
  const isPainted = element => {
    const { backgroundColor, backgroundImage, borderTopWidth } = getComputedStyle(element)
    return backgroundImage !== 'none' || borderTopWidth !== '0px' || !/^rgba\\(.*, 0\\)$/.test(backgroundColor)
  }
  const saysOrShows = element => [...element.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.data.trim())
    || element.matches('img, svg, canvas, video, iframe, input, textarea, select, button') || element !== document.body && isPainted(element)
  const shows = [document.body, ...document.body.querySelectorAll('*')].some(element => {
    const { width, height } = element.getBoundingClientRect()
    return width > 0 && height > 0 && element.checkVisibility({ visibilityProperty: true })
      && !element.matches('script, style') && saysOrShows(element)
  })
  parent.postMessage({ showsNothing: !shows }, '*')
}, 2000))</script>`

const frameAround = ({ page }: { page: string }) => `<!doctype html><title></title>
<iframe sandbox="allow-scripts" style="width:1200px;height:900px;border:0" src="${page}"></iframe>
<script>onmessage = ({ data }) => { if (typeof data.showsNothing === 'boolean') document.title = data.showsNothing }</script>`

const foldersIn = ({ path }: { path: string }) => {
  const names = existsSync(path) ? readdirSync(path) : []

  return names.map(name => join(
    path,
    name,
  ))
}

function headlessShell(): string | undefined {
  const installed = PLAYWRIGHT_BROWSERS
    .flatMap(folder => foldersIn({
      path: join(
        homedir(),
        folder,
      ),
    }))
    .filter(folder => folder.includes(HEADLESS_SHELL))
    .sort()
    .flatMap(folder => foldersIn({ path: folder }))
    .map(folder => join(
      folder,
      PROGRAM,
    ))
    .filter(program => existsSync(program))
    .at(-1)

  return installed ?? findProgram({ command: PROGRAM })
}

const asShown = ({ html }: { html: string }) => {
  const doctype = doctypeOf({ html })

  return `${doctype}<meta http-equiv="Content-Security-Policy" content="${NO_NETWORK}">${IN_THE_PAGE}${html.slice(doctype.length)}${LOOK}`
}

// The one thing about its looks the agent hears without the owner: a page that opens empty. Without such a browser on this computer it says nothing.
export async function showsNothing({ html }: { html: string }): Promise<boolean> {
  const shell = headlessShell()

  if (!shell) {
    return false
  }

  const folder = mkdtempSync(join(
    tmpdir(),
    'drawing-',
  ))

  try {
    const page = join(
      folder,
      'page.html',
    )
    const frame = join(
      folder,
      'frame.html',
    )
    writeFileSync(
      page,
      asShown({ html }),
    )
    writeFileSync(
      frame,
      frameAround({ page: pathToFileURL(page).href }),
    )
    const { stdout } = await runProcess({
      command: shell,
      args: [
        '--headless',
        '--no-first-run',
        '--use-mock-keychain',
        '--password-store=basic',
        `--user-data-dir=${join(
          folder,
          'profile',
        )}`,
        '--virtual-time-budget=4000',
        '--dump-dom',
        pathToFileURL(frame).href,
      ],
      timeout: TIMEOUT_MS,
    })

    return RESULT.exec(stdout)?.[1] === 'true'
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
