import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { findProgram } from '#core/find-program.ts'
import { runProcess } from '#core/run-process.ts'
import { NO_NETWORK } from './serve.ts'

const PHONE_WIDTH = 390
const MOST_NAMED = 5
const TIMEOUT_MS = 10_000
const RESULT = /<title>(\[.*?\])<\/title>/
const PLAYWRIGHT_BROWSERS = [
  'Library/Caches/ms-playwright',
  '.cache/ms-playwright',
]
const HEADLESS_SHELL = 'chromium_headless_shell-'
const PROGRAM = 'chrome-headless-shell'
const DOCTYPE = /^(?:\s|<!--[\s\S]*?-->)*<!doctype[^>]*>/i

const MEASURE = `<script>addEventListener('load', () => setTimeout(() => {
  const out = [...document.body.querySelectorAll('*')].filter(element => {
    const { right, width } = element.getBoundingClientRect()
    return width > 0 && right > ${PHONE_WIDTH + 1}
  })
  const named = out.filter(element => !out.some(other => other !== element && element.contains(other))).map(element => {
    const words = (element.innerText ?? '').replace(/\\s+/g, ' ').trim().slice(0, 60)
    const name = element.tagName.toLowerCase() + (element.id ? '#' + element.id : '') + [...element.classList].slice(0, 2).map(one => '.' + one).join('')
    return name + (words ? ' "' + words + '"' : '') + ' ends at ' + Math.round(element.getBoundingClientRect().right) + ' px'
  })
  parent.postMessage([...new Set(named)].slice(0, ${MOST_NAMED}), '*')
}, 300))</script>`

const phoneAround = ({ page }: { page: string }) => `<!doctype html><title>[]</title>
<iframe sandbox="allow-scripts" style="width:${PHONE_WIDTH}px;height:844px;border:0" src="${page}"></iframe>
<script>onmessage = ({ data }) => { document.title = JSON.stringify(data) }</script>`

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

const withoutNetwork = ({ html }: { html: string }) => {
  const doctype = DOCTYPE.exec(html)?.[0] ?? ''

  return `${doctype}<meta http-equiv="Content-Security-Policy" content="${NO_NETWORK}">${html.slice(doctype.length)}`
}

const decoded = ({ text }: { text: string }) => text.replaceAll(
  '&lt;',
  '<',
).replaceAll(
  '&gt;',
  '>',
)
  .replaceAll(
    '&amp;',
    '&',
  )

// A hint for the worker, so without such a browser on this computer it says nothing.
export async function tooWideOnPhone({ html }: { html: string }): Promise<string[]> {
  const shell = headlessShell()

  if (!shell) {
    return []
  }

  const folder = mkdtempSync(join(
    tmpdir(),
    'phone-',
  ))

  try {
    const page = join(
      folder,
      'page.html',
    )
    const phone = join(
      folder,
      'phone.html',
    )
    writeFileSync(
      page,
      withoutNetwork({ html }) + MEASURE,
    )
    writeFileSync(
      phone,
      phoneAround({ page: pathToFileURL(page).href }),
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
        pathToFileURL(phone).href,
      ],
      timeout: TIMEOUT_MS,
    })
    const named = RESULT.exec(stdout)?.[1]

    return named ? JSON.parse(decoded({ text: named })) as string[] : []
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
