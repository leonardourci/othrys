// Runs for: README.md, apps/site
// Holds: every file, section and language a page of the site names exists in the build, the install commands are the README's, both languages say the same things, and the Worker keeps GitHub's star count, tries twice, falls back to the last number and never invents one.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { answerStars, type StarsCache } from '#site/worker.ts'
import { en } from '#site/words/en.ts'
import { pt } from '#site/words/pt.ts'

const PAGES = [
  { page: 'index.html' },
  { page: 'pt/index.html' },
]
const BUILD_LIMIT_MS = 30_000
const NOW = Date.parse('2026-12-26T22:00:00Z')
const MINUTE_MS = 60_000

let site: string

beforeAll(() => {
  site = mkdtempSync(join(
    tmpdir(),
    'site-',
  ))
  execFileSync(
    process.execPath,
    [
      join(
        import.meta.dirname,
        '../../apps/site/build.ts',
      ),
      site,
    ],
    {
      stdio: 'pipe',
      timeout: BUILD_LIMIT_MS,
    },
  )
})

const read = ({ file }: { file: string }) => readFileSync(
  join(
    site,
    file,
  ),
  'utf8',
)
const matches = ({
  text,
  pattern,
}: {
  text: string
  pattern: RegExp
}) => [...text.matchAll(pattern)].map(([
  , found,
]) => found!)

test.for(PAGES)(
  '$page names only files and sections that exist',
  ({ page }) => {
    const html = read({ file: page })
    const files = matches({
      text: html,
      pattern: /(?:href|src|srcset|data-(?:computer|phone)-(?:light|dark))="(\/[^"#]*)"/g,
    })
    const inStyle = matches({
      text: html,
      pattern: /url\("(\/[^"]+)"\)/g,
    })
    const sections = matches({
      text: html,
      pattern: /href="#([^"]+)"/g,
    })

    expect(files.length).toBeGreaterThan(20)
    expect([
      ...files,
      ...inStyle,
    ].filter(file => !existsSync(join(
      site,
      file,
    )))).toEqual([])
    expect(sections.filter(id => !html.includes(`id="${id}"`))).toEqual([])
  },
)

test(
  'each page names itself, its other language and its share picture by full addresses that the site map repeats',
  () => {
    const siteMap = matches({
      text: read({ file: 'sitemap.xml' }),
      pattern: /<loc>([^<]+)<\/loc>/g,
    })
    const canonical = PAGES.map(({ page }) => matches({
      text: read({ file: page }),
      pattern: /rel="canonical" href="([^"]+)"/g,
    })[0])

    expect(siteMap).toEqual(canonical)

    for (const { page } of PAGES) {
      const html = read({ file: page })
      const languages = matches({
        text: html,
        pattern: /rel="alternate" hreflang="[^"]+" href="([^"]+)"/g,
      })
      const [share] = matches({
        text: html,
        pattern: /property="og:image" content="([^"]+)"/g,
      })

      expect(new Set(languages)).toEqual(new Set(siteMap))
      expect(existsSync(join(
        site,
        new URL(share!).pathname,
      ))).toBe(true)
    }
  },
)

test(
  'the data for search engines holds the app, its source and the questions the page shows',
  () => {
    for (const [
      page,
      words,
    ] of [
        [
          'index.html',
          en,
        ],
        [
          'pt/index.html',
          pt,
        ],
      ] as const) {
      const [data] = matches({
        text: read({ file: page }),
        pattern: /<script type="application\/ld\+json">(.+?)<\/script>/g,
      })
      const { '@graph': parts } = JSON.parse(data!) as {
        '@graph': {
          '@type': string
          'mainEntity'?: { name: string }[]
        }[]
      }

      expect(parts.map(part => part['@type'])).toEqual([
        'SoftwareApplication',
        'SoftwareSourceCode',
        'FAQPage',
      ])
      const questions = parts[2]!.mainEntity!.map(({ name }) => name)
      expect(questions).toEqual(words.questions.list.map(([question]) => question))
    }
  },
)

test(
  'the page and the file for agents give the README’s install commands',
  () => {
    const readme = readFileSync(
      join(
        import.meta.dirname,
        '../../README.md',
      ),
      'utf8',
    )
    const [commands] = matches({
      text: readme,
      pattern: /## Get started[\s\S]*?```sh\n([\s\S]*?)\n```/g,
    })
    const [shown] = matches({
      text: read({ file: 'index.html' }),
      pattern: /<pre id="commands"[^>]*>([\s\S]*?)<\/pre>/g,
    })

    expect(shown!.replaceAll(
      '&quot;',
      '"',
    )).toBe(commands)
    expect(read({ file: 'llms.txt' })).toContain(commands)
  },
)

// The type of the Portuguese words cannot see a list that is shorter than the English one.
test(
  'Portuguese has every step, feature and question English has',
  () => {
    const lengths = ({ words }: { words: unknown }): unknown => {
      if (Array.isArray(words)) {
        return words.map(item => lengths({ words: item }))
      }

      return words !== null && typeof words === 'object'
        ? Object.fromEntries(Object.entries(words).map(([
          name,
          item,
        ]) => [
          name,
          lengths({ words: item }),
        ]))
        : 'text'
    }

    expect(lengths({ words: pt })).toEqual(lengths({ words: en }))
  },
)

function visitors() {
  const kept = new Map<string, Response>()
  /* eslint-disable othrys/object-params -- the browser owns the cache's signatures and Cloudflare the context's. */
  const cache: StarsCache = {
    match: async key => kept.get(String(key))?.clone(),
    put: async (
      key,
      answer,
    ) => void kept.set(
      String(key),
      answer,
    ),
  }
  const github = vi.fn<() => Promise<Response>>()
  vi.stubGlobal(
    'fetch',
    github,
  )
  onTestFinished(() => void vi.unstubAllGlobals())

  const context = ({ saving }: { saving: Promise<unknown>[] }) => ({
    waitUntil: (work: Promise<unknown>) => void saving.push(work),
  })
  /* eslint-enable othrys/object-params */

  const visit = async ({ minutes }: { minutes: number }) => {
    const saving: Promise<unknown>[] = []
    const answer = await answerStars({
      cache,
      key: 'https://site/kept-stars',
      now: NOW + minutes * MINUTE_MS,
      context: context({ saving }),
    })
    await Promise.all(saving)

    return (await answer.json() as { stars: number | null }).stars
  }

  return {
    github,
    visit,
  }
}

const stars = ({ count }: { count: unknown }) => Response.json({ stargazers_count: count })
const refusal = () => new Response(
  'rate limit exceeded',
  { status: 403 },
)

test(
  'GitHub is asked once in ten minutes, and a new number shows after that',
  async () => {
    const {
      github,
      visit,
    } = visitors()
    github.mockResolvedValueOnce(stars({ count: 4 })).mockResolvedValueOnce(stars({ count: 5 }))

    expect(await visit({ minutes: 0 })).toBe(4)
    expect(await visit({ minutes: 9 })).toBe(4)
    expect(github).toHaveBeenCalledTimes(1)
    expect(await visit({ minutes: 11 })).toBe(5)
  },
)

test(
  'a refused read is tried once more, then the last number stays',
  async () => {
    const {
      github,
      visit,
    } = visitors()
    github.mockResolvedValueOnce(refusal()).mockResolvedValueOnce(stars({ count: 4 }))

    expect(await visit({ minutes: 0 })).toBe(4)

    github.mockImplementation(async () => refusal())

    expect(await visit({ minutes: 60 })).toBe(4)
  },
)

test.for([
  {
    name: 'refuses',
    answer: async () => refusal(),
  },
  {
    name: 'does not answer',
    answer: () => Promise.reject(new TypeError('fetch failed')),
  },
  {
    name: 'answers without a number',
    answer: async () => stars({ count: 'many' }),
  },
])(
  'no number is shown when GitHub $name and none was kept',
  async ({ answer }) => {
    const {
      github,
      visit,
    } = visitors()
    github.mockImplementation(answer)

    expect(await visit({ minutes: 0 })).toBeNull()
  },
)
