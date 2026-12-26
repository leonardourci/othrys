// Writes the finished site into dist/: two pages, their files under names that change with their content, and what search engines and agents read.
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { extname, join, parse } from 'node:path'
import { INSTALL, renderMissing, renderPage, REPOSITORY, type Asset } from './page.ts'
import { en, type Words } from './words/en.ts'
import { pt } from './words/pt.ts'

const HERE = import.meta.dirname
// Change it here when the site moves to a name of its own.
const ADDRESS = 'https://othrys.leonardoguimaraesurci.workers.dev'
const HASH_LENGTH = 10
const HASHED_FOLDERS = [
  'pictures',
  'public/fonts',
]
const PAGES = [
  en,
  pt,
]

const [chosen] = process.argv.slice(2)
const target = chosen ?? join(
  HERE,
  'dist',
)
const read = ({ path }: { path: string }) => readFileSync(
  join(
    HERE,
    path,
  ),
  'utf8',
)

function save({
  path,
  content,
}: {
  path: string
  content: string
}) {
  const file = join(
    target,
    path,
  )
  mkdirSync(
    parse(file).dir,
    { recursive: true },
  )
  writeFileSync(
    file,
    content,
  )
}

// The first bytes of a WebP or PNG file hold its size.
function sizeOf({
  file,
  data,
}: {
  file: string
  data: Buffer
}) {
  if (extname(file) === '.png') {
    return {
      width: data.readUInt32BE(16),
      height: data.readUInt32BE(20),
    }
  }

  if (extname(file) !== '.webp') {
    return {
      width: 0,
      height: 0,
    }
  }

  if (data.toString(
    'latin1',
    12,
    16,
  ) !== 'VP8 ') {
    throw new Error(`${file} is not a plain WebP picture; make it again with pnpm site:pictures`)
  }

  return {
    width: data.readUInt16LE(26) & 0x3fff,
    height: data.readUInt16LE(28) & 0x3fff,
  }
}

function copyAssets() {
  const assets = new Map<string, Asset>()
  const previews = JSON.parse(read({ path: 'pictures/previews.json' })) as Record<string, string>
  mkdirSync(
    join(
      target,
      'assets',
    ),
    { recursive: true },
  )

  for (const folder of HASHED_FOLDERS) {
    for (const file of readdirSync(join(
      HERE,
      folder,
    )).filter(name => !name.endsWith('.json'))) {
      const data = readFileSync(join(
        HERE,
        folder,
        file,
      ))
      const {
        name,
        ext,
      } = parse(file)
      const hash = createHash('sha256').update(data)
        .digest('hex')
        .slice(
          0,
          HASH_LENGTH,
        )
      const url = `/assets/${name}.${hash}${ext}`
      writeFileSync(
        join(
          target,
          url,
        ),
        data,
      )
      assets.set(
        file,
        {
          url,
          preview: previews[file],
          ...sizeOf({
            file,
            data,
          }),
        },
      )
    }
  }

  return assets
}

const structuredData = ({ words }: { words: Words }) => JSON.stringify({
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'SoftwareApplication',
      '@id': `${ADDRESS}/#app`,
      'name': 'Othrys',
      'description': words.description,
      'url': `${ADDRESS}${words.path}`,
      'applicationCategory': 'DeveloperApplication',
      'operatingSystem': 'macOS, Linux, Android',
      'softwareRequirements': 'Node.js 22.13 or newer; Claude Code, Codex or Pi',
      'downloadUrl': `${REPOSITORY}/releases/latest`,
      'license': 'https://www.apache.org/licenses/LICENSE-2.0',
      'isAccessibleForFree': true,
      'offers': {
        '@type': 'Offer',
        'price': 0,
        'priceCurrency': 'USD',
      },
      'sameAs': REPOSITORY,
    },
    {
      '@type': 'SoftwareSourceCode',
      'name': 'Othrys',
      'codeRepository': REPOSITORY,
      'programmingLanguage': [
        'TypeScript',
        'Rust',
      ],
      'runtimePlatform': 'Node.js',
      'license': 'https://www.apache.org/licenses/LICENSE-2.0',
      'targetProduct': { '@id': `${ADDRESS}/#app` },
    },
    {
      '@type': 'FAQPage',
      'inLanguage': words.language,
      'mainEntity': words.questions.list.map(([
        question,
        answer,
      ]) => ({
        '@type': 'Question',
        'name': question,
        'acceptedAnswer': {
          '@type': 'Answer',
          'text': answer,
        },
      })),
    },
  ],
}).replaceAll(
  '<',
  '\\u003c',
)

// People ask an AI which tool to take: these are the facts of the page without its looks.
const factsForAgents = () => {
  const {
    description,
    how,
    subscriptions,
    phone,
    point,
    memory,
    machines,
    yours,
    everything,
    install,
    questions,
  } = en
  const lines = ({ list }: { list: string[][] }) => list.map(([
    title,
    text,
  ]) => `- ${title}: ${text}`).join('\n')

  return `# Othrys

> ${description}

- Repository: ${REPOSITORY}
- License: Apache-2.0
- Price: free
- Agents: Claude Code, Codex and Pi, with several logins of each; other agent CLIs through a command in the settings
- Runs on: macOS and Linux with Node.js 22.13 or newer; opens in any browser; apps for macOS, Linux and Android
- Data: plain files in ~/.othrys on your own computer; no hosted service, no account, no tracking

## ${how.title}

${lines({ list: how.steps })}

## What it does

${lines({
  list: [
    ...subscriptions.facts,
    ...phone.facts,
    point.comment,
    point.drawing,
    [
      memory.title,
      `${memory.lead} ${memory.more}`,
    ],
    [
      machines.title,
      machines.lead,
    ],
    ...everything.list,
  ],
})}

## ${yours.notTitle}

${yours.not.map(text => `- ${text}`).join('\n')}

## Install

${install.lead}

\`\`\`sh
${INSTALL}
\`\`\`

## Questions

${questions.list.map(([
  question,
  answer,
]) => `### ${question}\n\n${answer}`).join('\n\n')}

## Documentation

- [Reference](${REPOSITORY}/blob/main/docs/othrys.md)
- [Remote access from a phone](${REPOSITORY}/blob/main/docs/remote-access.md)
- [Data, privacy and uninstall](${REPOSITORY}/blob/main/docs/data.md)
- [Releases](${REPOSITORY}/releases)
`
}

const siteMap = () => `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${PAGES.map(({ path }) => `<url><loc>${ADDRESS}${path}</loc>${PAGES.map(page => `<xhtml:link rel="alternate" hreflang="${page.language}" href="${ADDRESS}${page.path}"/>`).join('')}</url>`).join('\n')}
</urlset>
`

const headers = ({ script }: { script: string }) => {
  const hash = createHash('sha256').update(script)
    .digest('base64')

  return `/*
  Content-Security-Policy: default-src 'none'; img-src 'self' data:; media-src 'self'; font-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
  Referrer-Policy: strict-origin-when-cross-origin
  X-Content-Type-Options: nosniff
/assets/*
  Cache-Control: public, max-age=31536000, immutable
`
}

// Only the build's own folder is emptied, never one somebody names.
if (!chosen) {
  rmSync(
    target,
    {
      recursive: true,
      force: true,
    },
  )
}

const assets = copyAssets()

const asset = ({ name }: { name: string }) => {
  const found = assets.get(name)

  if (!found) {
    throw new Error(`${name} is missing in apps/site; make the pictures with pnpm site:pictures`)
  }

  return found
}

for (const file of readdirSync(join(
  HERE,
  'public',
)).filter(name => name !== 'fonts')) {
  cpSync(
    join(
      HERE,
      'public',
      file,
    ),
    join(
      target,
      file,
    ),
  )
}

const style = read({ path: 'site.css' }).replaceAll(
  /url\("([^"]+)"\)/g,
  (
    _,
    name: string,
  ) => `url("${asset({ name }).url}")`,
)
const script = stripTypeScriptTypes(read({ path: 'browser.ts' })).trim()

for (const words of PAGES) {
  save({
    path: join(
      words.path,
      'index.html',
    ),
    content: renderPage({
      words,
      asset,
      address: ADDRESS,
      style,
      script,
      data: structuredData({ words }),
    }),
  })
}

save({
  path: '404.html',
  content: renderMissing({ style }),
})
save({
  path: 'sitemap.xml',
  content: siteMap(),
})
save({
  path: 'robots.txt',
  content: `User-agent: *\nAllow: /\n\nSitemap: ${ADDRESS}/sitemap.xml\n`,
})
save({
  path: 'llms.txt',
  content: factsForAgents(),
})
save({
  path: '_headers',
  content: headers({ script }),
})
console.log(`Built ${PAGES.length} pages and ${assets.size} files into ${target}`)
